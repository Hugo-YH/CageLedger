"""Read archived scan findings and deduplicated quality issues at their own grains."""

import re

from .grounding import calendar_periods, period_filters
from .query import DATASETS, Query, authorized_snapshot, execute_pageable
from .read_catalog import visible_catalog

_TOPIC = re.compile(
    r"数据(?:质量)?(?:核查|检查|扫描|审查|排查)|数据质量|质量(?:核查|扫描|检查|问题)|核查(?:结果|留档|扫描|批次|发现|台账)|扫描(?:留档|报告)"
)
_COUNT = re.compile(r"多少|几(?:个|条|项|次|批)|数量|总量|数目|数[？?。\s]*$|条数|合计|总数")
_UNIQUE = re.compile(
    r"去重|不重复|不同|独立|唯一|问题(?:台账|登记册|目录|清单)|不同问题|不重样|不算重复|同一.{0,4}(?:只算一次|算一项)"
)
_SUM = re.compile(
    r"历次|每次|各次|逐次|各批次|那几次|每轮|历轮|每批|算[上入]重复|含重复|重复(?:也|照样)算|发现(?:条)?数(?:加总|之和)|累加|加起来"
)
_LATEST = re.compile(r"最新(?:的|一)?(?:轮|批|次|留档)?|最近一(?:批|次|轮)|最后一(?:次|轮|批)")
_FIRST = re.compile(r"首次(?:发现|登记|记录)|新发现|新增")
_STATUS = {
    "needs_review": "未处理|需要复核|需要核查|待审核|待复核|待核查|待核对|需复核|需核查|待处理|需审核",
    "retained_history": "保留历史|保留的历史",
}
_SCAN_COUNT = re.compile(r"扫(?:描)?了几次|(?:多少|几)(?:次|轮|批)(?:扫描|核查|检查)|(?:扫描|核查)(?:次数|批次数)")
_TERMS = re.compile(
    r"数据|质量|核查|检查|审查|扫描|批次|问题|发现|留档|台账|登记册|目录|记录|结果|报告|清单|"
    r"搜出|扫出|查出|检出|排查|查到|扫到|发现|算[上入]|统计|合计|总计|加总|累计|总共|一共|汇总|总量|条数|数量|总数|数目|"
    r"仍然|仍|重叠|同时|以及|各自|各|究竟|到底|咱们|麻烦|有啥|来看|跑出来|查出来|扫出来|报出|异常|标记|只看|分别|目前|到现在|现在|当前|以往|历史|所有|全部|全站|整体|请问|帮我|想知道|告诉我|请|算一下|查一下|看看|看下|一下|"
    r"有多少|还有|多少|几|条|个|项|轮|批|次|数|是|了|的|总|共|有|中|在|出|还|里|呢|啊|吗|和|与|及|分别|\s|[，,？?。！!、:：；;]"
)


def _reading(question, today):
    if not _TOPIC.search(question) or not _COUNT.search(question):
        return None
    periods = calendar_periods(question, today)
    if len(periods) > 1 or any(p.bound for p in periods):
        return None
    period = next(iter(periods), None)
    text = question.replace(period.text, " ") if period else question
    latest, first = bool(_LATEST.search(text)), bool(_FIRST.search(text))
    status = [key for key, wording in _STATUS.items() if re.search(wording, text)]
    distinct, summed, scans = bool(_UNIQUE.search(text)), bool(_SUM.search(text)), bool(_SCAN_COUNT.search(text))
    # “历次扫描有几个不重复的问题” names the scope, not a request for two measures.
    both = distinct and summed and bool(re.search(r"分别|各是多少|以及|同时|各有多少", text))
    for pattern in (_TOPIC, _UNIQUE, _SUM, _FIRST, _SCAN_COUNT, _LATEST, *(re.compile(s) for s in _STATUS.values())):
        text = pattern.sub("", text)
    if _TERMS.sub("", text) or len(status) > 1 or latest and (first or status) or period and status and not first:
        return None
    if scans and re.search(r"发现|问题", question):
        return None
    if latest and (distinct or scans):
        return None
    if latest:
        modes = ("latest",)
    elif scans:
        modes = ("batches",)
    elif first or status or distinct and not both:
        modes = ("issues",)
    elif summed and not both:
        modes = ("scans",)
    else:
        modes = ("scans", "issues")
    return modes, period, first, next(iter(status), None)


def quality_answer(actor, question, today, *, database_path=None, room_id=None, progress=None):
    reading = _reading(question, today)
    if not reading or room_id:
        return None
    modes, period, first, status = reading
    coverage = f"{period.start.isoformat()} 至 {period.end.isoformat()}" if period else "全部已登记期间"
    with authorized_snapshot(actor, database_path=database_path) as (conn, check, access):
        catalog = visible_catalog(DATASETS, access)
        if "data_quality_scans" not in catalog:
            return {"answer": "当前账号可查的业务来源中没有数据核查留档。", "results": []}
        if progress:
            progress("read_business_data", "核对数据核查留档与问题登记")
        results, items, sentences, missing = [], [], [], []

        def read(dataset, *, date_field=None, filters=(), **request):
            dates = period_filters(dataset, date_field, period) if period else []
            q = Query({"dataset": dataset, "filters": [*filters, *dates], **request}, catalog)
            result = execute_pageable(q, conn, check, {}, access)
            results.append(result)
            return result["rows"]

        def cited(label, basis, unit, text, *, scope=coverage):
            items.append(
                {"label": label, "basis": basis, "unit": unit, "period": scope, "resultIndexes": [len(results) - 1]}
            )
            sentences.append(text)

        if "latest" in modes:
            rows = read(
                "data_quality_scans",
                date_field="scannedAt",
                select=["id", "scannedAt", "findingCount"],
                orderBy=[{"field": "scannedAt", "direction": "desc"}, {"field": "id", "direction": "desc"}],
                limit=1,
            )
            if rows:
                row = rows[0]
                cited(
                    "最近一次扫描发现数",
                    "指定范围内最近一次核查的留档发现数。",
                    "条",
                    f"最近一次数据核查（{row['scannedAt']}）登记了 {row['findingCount']} 条发现。",
                    scope=row["scannedAt"],
                )
            else:
                missing.append("此期间没有已归档扫描。")
                cited("最近一次扫描", "按留档扫描时间选取。", "次", missing[-1])
        elif any(m in modes for m in ("scans", "batches")) or period and not first:
            metrics = [{"op": "count", "as": "scans"}]
            if "batches" not in modes:
                metrics.append({"op": "sum", "field": "findingCount", "as": "findings"})
            row = read("data_quality_scans", date_field="scannedAt", metrics=metrics)[0]
            scans = row["scans"]
            scan_total = row.get("findings")
            if "batches" in modes:
                cited("核查批次", "按扫描时间统计已归档扫描次数。", "次", f"{coverage}有 {scans} 次已归档扫描。")
            elif "scans" in modes:
                if not scans:
                    missing.append("所查期间没有已归档扫描。")
                text = f"{coverage}的 {scans} 次扫描累计记录 {scan_total} 条发现。" if scans else missing[-1]
                cited(
                    "历次扫描累计发现数", "按每次扫描留档的发现条数求和，重复出现的问题在每次扫描均计入。", "条", text
                )

        if "issues" in modes:
            filters = [{"field": "status", "op": "eq", "value": status}] if status else []
            if period and not first:
                row = read(
                    "data_quality_observations",
                    date_field="scan.scannedAt",
                    metrics=[
                        {"op": "countDistinct", "field": "issueId", "as": "issues"},
                        {"op": "count", "as": "links"},
                    ],
                )[0]
                count = row["issues"]
                basis = "限定留档扫描日期，跨扫描按关联的问题 ID 去重。"
                if not scans or row["links"] != scan_total:
                    missing.append("所查期间缺少扫描留档或完整的问题关联，去重总数待核实。")
                    text = missing[-1]
                else:
                    text = f"这些扫描涉及 {count} 项不同的问题。"
            else:
                row = read(
                    "data_quality_issues",
                    date_field="firstSeenAt",
                    filters=filters,
                    metrics=[{"op": "count", "as": "issues"}],
                )[0]
                state = {"needs_review": "待核查", "retained_history": "保留历史"}.get(status, "")
                scope = f"{coverage}首次登记的" if period else "已登记的"
                basis = "按去重问题台账的独立问题记录计数。" + ("按首次登记日期筛选。" if period else "")
                text = f"去重问题台账中{scope}{state}问题有 {row['issues']} 项。"
            cited("去重问题数", basis, "项", text)
        return {
            "answer": "".join(sentences),
            "results": results,
            "evidence": {
                "basis": "查询站内已保存的核查留档和问题登记。",
                "items": items,
                "completeness": "partial" if missing else "complete",
                "scopeLabels": [coverage],
                **({"missing": missing} if missing else {}),
            },
        }
