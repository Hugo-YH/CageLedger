"""Reconcile three registered business workflows inside the actor's current read snapshot."""

import json
from dataclasses import dataclass

from .catalog import DATASETS
from .model import QueryError, QueryLimitError
from .paging import display_page_size, remember_query
from .query import MAX_RESULT_BYTES
from .read_catalog import visible_catalog


@dataclass(frozen=True)
class Chain:
    sources: tuple[str, ...]
    # All arms expose an actual business row and a link to its subject.
    ctes: str
    arms: dict[str, str]
    basis: str
    unit: str
    labels: tuple[str, str, str]


def _receipt(catalog, room_limited):
    ctes = f"""b AS ({catalog["intake_batches"].source}), t AS ({catalog["placement_tasks"].source}),
        raw_r AS ({catalog["intake_receipts"].source}),
        r AS (SELECT batchId, id, count(*) AS copies, min(receiptDate) AS receiptDate FROM raw_r GROUP BY batchId,id)"""
    arms = {
        "placement_tasks": """
            SELECT b.id rootId, b.batchNo rootName, t.id recordId, t.roomId,
              CASE WHEN r.id IS NULL OR r.copies!=1 OR NULLIF(r.receiptDate,'') IS NULL THEN '待核实'
                   WHEN t.status='active' AND NULLIF(t.actualMoveInDate,'') IS NOT NULL THEN '已入房'
                   WHEN t.status IN ('pending','reserved') AND NULLIF(t.actualMoveInDate,'') IS NULL THEN '待入房'
                   WHEN t.status='cancelled' THEN '已取消' ELSE '待核实' END stage,
              CASE WHEN r.id IS NULL THEN '缺对应的接收明细' WHEN r.copies!=1 THEN '同一接收编号重复'
                   WHEN NULLIF(r.receiptDate,'') IS NULL THEN '缺实际接收日期'
                   WHEN t.status='active' AND NULLIF(t.actualMoveInDate,'') IS NULL THEN '缺实际入房日期'
                   WHEN t.status IN ('pending','reserved') AND NULLIF(t.actualMoveInDate,'') IS NOT NULL
                     THEN '任务状态与实际入房日期不一致'
                   WHEN t.status IS NULL OR t.status NOT IN ('active','pending','reserved','cancelled')
                     THEN '任务状态未识别' END gap,
              r.receiptDate eventDate, t.plannedMoveInDate nextDate,
              t.actualMoveInDate actualDate, coalesce(t.animalRecordId,t.receiptId) detail,
              json_object('receiptId',r.id,'animalRecordId',t.animalRecordId,'status',t.status) attributes
            FROM t JOIN b ON b.id=t.batchId LEFT JOIN r ON r.batchId=t.batchId AND r.id=t.receiptId
            WHERE coalesce(b.intakePurpose,'housing')!='direct_sampling'
            AND (b.status='received' OR r.id IS NOT NULL)"""
    }
    if not room_limited:
        # A shared receipt with no *visible* task says nothing about other rooms.
        arms.update(
            intake_receipts="""
                SELECT b.id rootId,b.batchNo rootName,r.id recordId,NULL roomId,'待核实' stage,
                    '接收记录缺进驻任务关联' gap,r.receiptDate eventDate,NULL nextDate,NULL actualDate,NULL detail,'{}' attributes
                FROM r JOIN b ON b.id=r.batchId WHERE coalesce(b.intakePurpose,'housing')!='direct_sampling'
                AND NOT EXISTS (SELECT 1 FROM t WHERE t.batchId=r.batchId AND t.receiptId=r.id)""",
            intake_batches="""
                SELECT b.id rootId,b.batchNo rootName,b.id recordId,NULL roomId,
                    CASE WHEN b.intakePurpose='direct_sampling' THEN '直接取材' ELSE '待核实' END stage,
                    CASE WHEN coalesce(b.intakePurpose,'housing')!='direct_sampling' THEN '批次缺逐次接收明细' END gap,
                    NULL eventDate,NULL nextDate,NULL actualDate,NULL detail,'{}' attributes
                FROM b WHERE b.status='received' AND
                (b.intakePurpose='direct_sampling' OR (NOT EXISTS (SELECT 1 FROM r WHERE r.batchId=b.id)
                  AND NOT EXISTS (SELECT 1 FROM t WHERE t.batchId=b.id)))""",
        )
    return Chain(
        tuple(arms),
        ctes,
        arms,
        "按预约批次 ID 和实际接收明细 ID 对应进驻任务，核对任务状态和实际入房日。",
        "项任务",
        ("实际接收日", "计划入房日", "实际入房日"),
    )


def _quarantine(catalog):
    ctes = f"""b AS ({catalog["quarantine_batches"].source}), t AS ({catalog["quarantine_tests"].source}),
        r AS ({catalog["quarantine_reports"].source}),
        versions AS (SELECT testId,count(*) n FROM r GROUP BY testId)"""
    arms = {
        "quarantine_tests": """
            SELECT b.id rootId,b.batchNo rootName,t.id recordId,NULL roomId,
               CASE WHEN v.n>0 AND t.state='issued' THEN '已出报告'
                    WHEN v.n IS NULL AND t.state='draft' THEN '待出报告' ELSE '待核实' END stage,
               CASE WHEN t.state='issued' AND v.n IS NULL THEN '已出具状态缺正式报告'
                    WHEN v.n>0 AND t.state IS NOT 'issued' THEN '报告与检测状态不一致'
                    WHEN t.state IS NULL OR t.state NOT IN ('issued','draft') THEN '缺已核实检测状态' END gap,
               b.businessDate eventDate,t.samplingDate nextDate,t.testDate actualDate,t.method detail,
               json_object('state',t.state,'retestOf',t.retestOf,'correctionOf',t.correctionOf,'method',t.method) attributes
            FROM t JOIN b ON t.quarantineBatchId=b.id LEFT JOIN versions v ON v.testId=t.id""",
        "quarantine_reports": """
            SELECT b.id rootId,b.batchNo rootName,r.id recordId,NULL roomId,'报告版本' stage,NULL gap,
               b.businessDate eventDate,NULL nextDate,r.issuedDate actualDate,
               coalesce(r.number,'编号未填写')||'（第 '||r.version||' 版）' detail,
               json_object('number',r.number,'testId',r.testId,'version',r.version,'issuedBy',r.issuedBy) attributes
            FROM r JOIN b ON r.quarantineBatchId=b.id""",
        "quarantine_batches": """
            SELECT b.id rootId,b.batchNo rootName,b.id recordId,NULL roomId,
               CASE WHEN b.completed THEN '整批已确认完成' ELSE '整批未确认完成' END stage,
               CASE WHEN NOT EXISTS(SELECT 1 FROM t WHERE t.quarantineBatchId=b.id) THEN '批次缺检测关联' END gap,
               b.businessDate eventDate,NULL nextDate,b.completedAt actualDate,NULL detail,'{}' attributes FROM b""",
    }
    return Chain(
        tuple(arms),
        ctes,
        arms,
        "按检疫批次 ID 关联检测、按检测 ID 核对正式报告版本；整批完成取人工确认记录。",
        "次检测",
        ("批次业务日", "采样日", "业务记录日期"),
    )


def _inspection(catalog):
    ctes = f"""f AS ({catalog["inspection_findings"].source}), e AS ({catalog["inspection_finding_events"].source}),
        i AS ({catalog["inspections"].source}), events AS
        (SELECT findingId,count(*) AS n,
            sum(eventType IN ('action_updated','resolved')) AS handled
         FROM e GROUP BY findingId)"""
    arms = {
        "inspection_findings": """
            SELECT f.id rootId,f.id rootName,f.id recordId,f.roomId,
              CASE f.status WHEN 'resolved' THEN '已结案' WHEN 'pending_recheck' THEN '待复查'
                   WHEN 'in_progress' THEN '处理中' WHEN 'pending' THEN '待处理' ELSE '待核实' END stage,
              CASE WHEN v.n IS NULL THEN '缺处置事件关联'
                   WHEN f.status IN ('resolved','pending_recheck','in_progress') AND v.handled=0 THEN '缺处置过程留档'
                   WHEN f.status='pending_recheck' AND NULLIF(f.recheckDueDate,'') IS NULL THEN '缺复查日期' END gap,
              date(i.submittedAt,'+8 hours') eventDate,f.recheckDueDate nextDate,f.resolvedAt actualDate,coalesce(f.actionNote,f.responsible) detail,
              json_object('responsible',f.responsible,'actionNote',f.actionNote,'status',f.status) attributes
            FROM f LEFT JOIN events v ON v.findingId=f.id LEFT JOIN i ON i.id=f.inspectionId""",
        "inspection_finding_events": """
            SELECT f.id rootId,f.id rootName,e.id recordId,f.roomId,
              CASE e.eventType WHEN 'created' THEN '异常登记' WHEN 'action_updated' THEN '处置更新'
                   WHEN 'resolved' THEN '结案留档' WHEN 'photo_added' THEN '添加现场照片' ELSE '其他事件' END stage,NULL gap,
              date(i.submittedAt,'+8 hours') eventDate,f.recheckDueDate nextDate,e.at actualDate,trim(coalesce(e.actor,'') || ' ' || coalesce(e.note,'')) detail,
              json_object('eventType',e.eventType,'actor',e.actor,'note',e.note) attributes
            FROM e JOIN f ON e.findingId=f.id LEFT JOIN i ON i.id=f.inspectionId""",
    }
    return Chain(
        tuple(arms),
        ctes,
        arms,
        "按巡检异常 ID 核对当前状态、复查期限和已留档的处置事件。",
        "项异常",
        ("巡检提交日", "应复查日", "记录日期"),
    )


def chain_definition(descriptor, access):
    catalog = visible_catalog(DATASETS, access)
    name = descriptor["chain"]
    if name == "receipt_placement":
        return _receipt(catalog, access.restricted or bool(descriptor.get("roomId")))
    if name == "quarantine_reports":
        return _quarantine(catalog)
    if name == "inspection_actions":
        return _inspection(catalog)
    raise QueryError("未登记这项跨业务核对。")


VIEW_PREDICATES = {
    "overview": "1",
    "pending": "stage IN ('待入房','待出报告','待复查','处理中','待处理')",
    "completed": "stage IN ('已入房','已出报告','报告版本','已结案','结案留档')",
    "missing": "gap IS NOT NULL",
}


def _scope(descriptor):
    conditions, params = [], []
    if identifier := descriptor.get("identifier"):
        keys = ["rootId", "rootName", "recordId"]
        # A child identifier selects exactly that record and rows with a real link
        # to it. Looking up a report or test never expands to unrelated siblings.
        if descriptor["chain"] == "quarantine_reports":
            keys.extend(["json_extract(attributes,'$.testId')", "json_extract(attributes,'$.number')"])
        elif descriptor["chain"] == "receipt_placement":
            keys.append("json_extract(attributes,'$.receiptId')")
        conditions.append("(" + " OR ".join(key + " = ?" for key in keys) + ")")
        params.extend([identifier] * len(keys))
    if room := descriptor.get("roomId"):
        conditions.append("roomId = ?")
        params.append(room)
    if focused := descriptor.get("focus"):
        conditions.append("source = ?")
        params.append(focused["source"])
        if types := focused.get("events"):
            conditions.append("json_extract(attributes,'$.eventType') IN (" + ",".join("?" for _ in types) + ")")
            params.extend(types)
        if state := focused.get("placementState"):
            conditions.extend(["json_extract(attributes,'$.status') = ?", "stage != '待核实'"])
            params.append(state)
        if focused.get("retestsOnly"):
            conditions.append("json_extract(attributes,'$.retestOf') IS NOT NULL")
        conditions.append(VIEW_PREDICATES[descriptor["view"]])
    if status := descriptor.get("findingStatus"):
        conditions.append("rootId IN (SELECT f.id FROM f WHERE f.status=?)")
        params.append(status)
    if descriptor.get("batchCompleted") is not None:
        conditions.append("rootId IN (SELECT b.id FROM b WHERE b.completed=?)")
        params.append(int(descriptor["batchCompleted"]))
    if descriptor.get("period"):
        start, end = descriptor["period"]
        conditions.append("eventDate BETWEEN ? AND ?")
        params += [start, end]
    return " AND ".join(conditions or ["1"]), params


def _facts(chain, sources):
    # Identifiers and all SQL fragments come from registered projections or the fixed definitions above.
    arms = [f"SELECT '{name}' AS source,n.* FROM ({chain.arms[name]}) n" for name in sources]
    return f"WITH {chain.ctes}, facts AS ({' UNION ALL '.join(arms)}) "


def totals(conn, check, chain, descriptor):
    conditions, params = _scope(descriptor)
    sql = _facts(chain, chain.sources)
    sql += f"""SELECT source,stage,gap,count(*) AS n, min(rootId) AS firstRoot, max(rootId) AS lastRoot
                FROM facts WHERE {conditions} GROUP BY source,stage,gap"""
    rows = conn.execute(sql, params).fetchall()
    check()
    return rows


def _target(source, row):
    root, record = row["rootId"], row["recordId"]
    if source == "placement_tasks":
        return {"view": "cages", "taskId": record, **({"roomId": row["roomId"]} if row["roomId"] else {})}
    if source in {"intake_receipts", "intake_batches"}:
        return {"view": "intake-batches", "batchId": root}
    if source == "quarantine_reports":
        return {"view": "quarantine-reports", "reportId": record, "batchId": root}
    if source in {"quarantine_tests", "quarantine_batches"}:
        return {
            "view": "quarantine-batches",
            "batchId": root,
            **({"testId": record} if source == "quarantine_tests" else {}),
        }
    return {"view": "animal-inspection-findings", "findingId": root}


def read_chain_page(conn, check, access, descriptor, offset, limit):
    chain = chain_definition(descriptor, access)
    source = descriptor["source"]
    conditions, params = _scope(descriptor)
    view = VIEW_PREDICATES[descriptor["view"]]
    sql = _facts(chain, (source,))
    sql += f"SELECT * FROM facts WHERE {conditions} AND {view} ORDER BY rootId,recordId LIMIT ? OFFSET ?"
    raw = conn.execute(sql, [*params, limit + 1, offset]).fetchall()
    check()
    labels = {
        "rootName": "业务对象",
        "recordId": "记录编号",
        "stage": "核实状态",
        "gap": "待核对",
        "eventDate": chain.labels[0],
        "nextDate": chain.labels[1],
        "actualDate": chain.labels[2],
        "detail": "相关登记",
    }
    more_labels = {
        "placement_tasks": {"receiptId": "接收明细 ID", "animalRecordId": "笼卡编号", "status": "任务状态码"},
        "quarantine_tests": {
            "method": "检测类别",
            "state": "检测状态码",
            "retestOf": "复检来源",
            "correctionOf": "更正来源",
        },
        "quarantine_reports": {"number": "报告编号", "testId": "检测 ID", "version": "报告版本", "issuedBy": "出具人"},
        "inspection_findings": {"responsible": "处置负责人", "actionNote": "当前处置说明", "status": "处置状态码"},
        "inspection_finding_events": {"actor": "事件记录人", "eventType": "事件类型", "note": "事件说明"},
    }.get(source, {})
    if focus := descriptor.get("focus"):
        labels.update({field: label for field, label in focus["fields"] if field in labels})
    records = raw[:limit]
    # Keep one shared set of columns across all pages, including missing dates.
    result = {
        "dataset": source,
        "label": DATASETS[source].label + (f"（{focus['label']}）" if focus and focus.get("label") else ""),
        "grain": DATASETS[source].grain,
        "columns": [{"key": k, "label": v, "type": "text"} for k, v in (labels | more_labels).items()],
        "rows": [{**{key: row[key] for key in labels}, **json.loads(row["attributes"])} for row in records],
        "targets": [_target(source, row) for row in records],
        "nextOffset": offset + limit if len(raw) > limit else None,
    }
    if len(json.dumps(result, ensure_ascii=False).encode()) > MAX_RESULT_BYTES:
        raise QueryLimitError("核对明细超过大小限制，请缩小查询范围。")
    return result


def count_result(goal, count, table_label):
    """Expose the same complete COUNT used for the answer, with its source grain."""
    source = goal["source"]
    spec = DATASETS[source]
    unit = {
        "placement_tasks": "项",
        "quarantine_tests": "次",
        "quarantine_reports": "份",
        "inspection_findings": "项",
        "inspection_finding_events": "条",
    }[source]
    scope = "全部匹配记录"
    if goal.get("retestsOnly"):
        scope = "有复检来源 ID 的检测记录"
    elif source == "quarantine_tests":
        scope = "全部匹配的检测记录（含复检）"
    elif goal.get("placementState"):
        scope = goal["label"] + "且接收关联和状态已核实的进驻任务"
    elif goal.get("events"):
        scope = "事件类型为 " + "、".join(goal["events"]) + " 的留档"
    return {
        "dataset": source,
        "label": table_label + "计数",
        "grain": "当前查询范围的完整计数",
        "columns": [
            {"key": "count", "label": "计数", "type": "integer"},
            {"key": "unit", "label": "单位", "type": "text"},
            {"key": "scope", "label": "统计范围", "type": "text"},
            {"key": "sourceGrain", "label": "原始记录粒度", "type": "text"},
        ],
        "rows": [{"count": count, "unit": unit, "scope": scope, "sourceGrain": spec.grain}],
        "nextOffset": None,
    }


def first_page(conn, check, access, descriptor):
    limit = display_page_size.get()
    result = read_chain_page(conn, check, access, descriptor, 0, limit)
    if result["nextOffset"] is not None:
        token = remember_query({"recordChain": descriptor, "limit": limit}, access, None)
        if token:
            result["page"] = {"token": token, "offset": 0, "previousOffset": None}
    return result
