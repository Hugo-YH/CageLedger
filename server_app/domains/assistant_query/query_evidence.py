"""Check the meaning of model queries and describe their results inside CageLedger."""

import re

from server_app.domains.billing.monthly_summary import FACILITY_LABELS

from .answer_shape import PlanMismatch as PlanMismatch
from .answer_shape import (
    QueryShapes,
    amount_components,
    amount_fields,
    counts_records,
    independently_matched_unit,
    matched_periods,
    relative_rank_matches,
    resolve_output_shapes,
    shape_for,
)
from .answer_shape import normalize_answer_queries as normalize_answer_queries
from .business_routes import asks_saved_sheet_metadata
from .enum_filters import display_value
from .model import QueryError
from .provenance import catalog_field as _field
from .provenance import field_unit, query_items
from .query import DATASETS, MAX_COLUMNS, Query

_DISPLAY_UNITS = {"只", "张", "笼", "人", "次", "天", "份", "秒", "页", "行", "列", "分", "条"}
_ANIMALS = re.compile(r"几只|多少只|多少动物(?!房|品系|种类|项目|批次|记录|实验)")
_CAGES = re.compile(r"几笼|多少笼|多少个?笼位")
_VALUE_OPS = {"sum", "min", "max"}
_ANIMAL_FIELDS = {
    "animalCount",
    "quantity",
    "registeredQuantity",
    "verifiedQuantity",
    "reservationQuantity",
    "suggestedQuantity",
}
_CAGE_FIELDS = {"cardCount", "cageCount"}
_CAGE_DATASETS = {"cage_cards", "slots"}


def _has_filter(request, field, allowed):
    for item in request.get("filters", ()):
        if item["field"] != field:
            continue
        if item["op"] not in {"in", "eq"}:
            continue
        values = item["value"] if item["op"] == "in" else [item["value"]]
        if values and all(value in allowed for value in values):
            return True
    return False


def _preserves_source_grain(dataset, field):
    spec = DATASETS[dataset]
    for name in field.split(".")[:-1]:
        relation = spec.relations[name]
        if not set(spec.key).issubset(relation.local):
            return False
        spec = DATASETS[relation.dataset]
    return True


def _animal_unit(dataset, field):
    return field.split(".")[-1] in _ANIMAL_FIELDS and (
        "只数" in _field(dataset, field).label or "动物结余" in _field(dataset, field).label
    )


_VERIFIED_RECEIPT = re.compile(r"实(?:收|到)|实际(?:接收|到货|收[了到])|已核实|已核对")
_REGISTERED = {
    "receptions": "registeredQuantity",
    "reception_registrations": "quantity",
    "reception_registration_lines": "quantity",
}
_FEE_AMOUNT = {"grossAmount", "supportAmount", "payableAmount"}
_HAN_NAME = r"[\u3400-\u9fff]{2,4}?"
_PERSON_SUFFIX = r"(?:教授|老师|博士|课题组|研究组|组)?"
_FEE_COMPARISON = re.compile(
    rf"({_HAN_NAME}{_PERSON_SUFFIX}(?:(?:和|与|、){_HAN_NAME}{_PERSON_SUFFIX})+)"
    r"(?=两人|两组|各自|分别|本月|上月|下月|上个|这个|去年|今年|过去|最近|的?饲养费|[0-9])"
)
_FEE_SINGLE = re.compile(
    rf"(?:^|[\s，,])({_HAN_NAME})(?:教授|老师|课题组|研究组|组)(?=的|上|下|本|今|去|应缴|产生|[0-9])"
)


def _fee_people(question):
    cleaned = re.sub(
        r"请帮我|帮我|请查|比较|对比|查查|看看|核对|分别统计|统计|原始负责人组合|原始组合|项目负责人", " ", question
    )
    pair = _FEE_COMPARISON.search(cleaned)
    if pair:
        people = {re.sub(r"(教授|老师|博士|课题组|研究组|组)$", "", name) for name in re.split("[和与、]", pair[1])}
        # These refer to the figures or periods being compared.
        if all(not re.search(r"产生|应缴|减免|支持|金额|月份|上月|本月|去[年]|饲养", name) for name in people):
            return people
    single = _FEE_SINGLE.search(cleaned)
    if single:
        return {single[1]}
    if named := re.match(rf"^\s*({_HAN_NAME})(?=的饲养费|上个|这个|本月|上月|最近|过去|[0-9]{{4}}年)", cleaned):
        if not re.search(r"所有|全部|全院|全体|设施|系统|整体|我想|请问|合计|总共|统计表", named[1]):
            return {named[1]}
    return set()


def _check_fees(question, requests):
    fees = [r for r in requests if r["dataset"] == "feeding_fee_monthly"]
    if not fees or not re.search(r"多少|金额|饲养费.{0,8}(?:总额|合计)|多少钱", question):
        return
    required = {
        field
        for term, field in (("应缴", "payableAmount"), ("产生", "grossAmount"), ("单位支持", "supportAmount"))
        if term in question
    }
    fields = {
        field
        for r in fees
        for field in [*r.get("select", ()), *(m.get("field") for m in r.get("metrics", ()) if m["op"] in _VALUE_OPS)]
    }
    if not fields & _FEE_AMOUNT or not required <= fields:
        raise PlanMismatch("fee_amount_field", "请读取问题所问的金额字段。")
    people = _fee_people(question)
    if not people:
        return
    separate_people = len(people) > 1 and not re.search(
        r"原始(?:负责人)?组合|精确匹配|只算单人|仅(?:查|看)单人", question
    )
    confirmed = set()
    for request in fees:
        scoped = set()
        for item in request.get("filters", ()):
            if item["field"] == "pi" and item["op"] in {"person", "eq", "in"}:
                scoped.update(item["value"] if item["op"] == "in" else [item["value"]])
        if not scoped or scoped - people:
            raise PlanMismatch("fee_person_scope", "请逐位限定提问中点名的负责人。")
        if separate_people:
            individual = [item for item in request.get("filters", ()) if item["field"] == "pi"]
            if len(individual) != 1 or individual[0]["op"] != "person":
                raise PlanMismatch("fee_person_overlap", "请分别按 person 匹配各位负责人，并保留共同负责组的原始金额。")
        if separate_people or len(scoped) > 1 and re.search(r"分别|各自|比较|对比", question):
            if "pi" not in request.get("groupBy", ()) and "pi" not in request.get("select", ()):
                raise PlanMismatch("fee_person_group", "请按原始负责人组合展示各组金额。")
        confirmed.update(scoped)
    if confirmed != people:
        raise PlanMismatch("fee_person_scope", "请涵盖提问中点名的每一位负责人。")


def _check_receipt_source(question, request, path):
    origin = request["dataset"]
    parts = path.split(".")
    for name in parts[:-1]:
        origin = DATASETS[origin].relations[name].dataset
    field = parts[-1]
    if _REGISTERED.get(origin) == field:
        # Keep stale registrations visible as missing in the all-record total.
        raise PlanMismatch("confirmed_registration", "请用 verifiedQuantity 核对当前来源版本的实收只数。")
    if (
        origin in {"intake_batches", "receptions", "placement_tasks", "cage_cards"}
        and field in {"quantity", "reservationQuantity", "animalCount", "suggestedQuantity"}
        and not re.search(r"预约|建议", question)
    ):
        raise PlanMismatch("actual_receipt_source", "请按实际接收日期及核实的接收登记查询实收数量。")


def _check_question(question, requests):
    if asks_saved_sheet_metadata(question) and not any(q["dataset"] == "quantity_sheets" for q in requests):
        raise PlanMismatch("source", "请按所问月份从 quantity_sheets 查询表内登记的字段。")
    _check_fees(question, requests)
    verified = _VERIFIED_RECEIPT.search(question) and not re.search(r"待核实|未核实|过期|未登记|缺项", question)
    animal_sum = False
    has_animals = has_cages = False
    for request in requests:
        dataset = request["dataset"]
        metrics = request.get("metrics", [])
        for metric in metrics:
            field, op = metric.get("field", ""), metric["op"]
            if op == "sum" and not _preserves_source_grain(dataset, field):
                raise PlanMismatch("measure_grain", "请从该指标所属的数据集汇总，避免多条明细重复累计同一数值。")
            if op in _VALUE_OPS and field:
                animal_field = _animal_unit(dataset, field)
                has_animals |= animal_field
                animal_sum |= op == "sum" and animal_field
                if verified:
                    _check_receipt_source(question, request, field)
                has_cages |= field.split(".")[-1] in _CAGE_FIELDS
            if op == "countDistinct" and field == "slotId":
                has_cages = True
            if dataset in _CAGE_DATASETS and op in {"count", "countDistinct"} and field in {"", "id"}:
                has_cages = True
            if (
                op in _VALUE_OPS
                and any(f["field"] == field and f["op"] == "notNull" for f in request.get("filters", ()))
                and not re.search(r"只看.*(?:登记|填)|排除.*(?:空|缺)|有值", question)
            ):
                raise PlanMismatch("missing_values_filtered", "请同时核对所查指标的缺项。")
            if (
                dataset == "quantity_rows"
                and op == "sum"
                and field in {"cageCount", "animalCount"}
                and any(term in question for term in ("在养", "结余", "存栏"))
            ):
                raise PlanMismatch("balance_grain", "请按所查日期核对各张表的结余。")
        for path in request.get("select", ()):
            if verified:
                _check_receipt_source(question, request, path)
            has_animals |= _animal_unit(dataset, path)
            has_cages |= path.split(".")[-1] in _CAGE_FIELDS
        if dataset == "slots" and "空笼位" in question and not _has_filter(request, "available", {True}):
            raise PlanMismatch("available_slots", "请按当前可用空位核对空笼位。")
        if dataset == "occupancies" and "在养" in question and not _has_filter(request, "status", {"active"}):
            raise PlanMismatch("current_occupancy_status", "请限定在用占用记录查询在养量。")
        if (
            dataset == "placement_tasks"
            and re.search(r"待[进入]驻|还没[进入]房", question)
            and not _has_filter(request, "status", {"pending", "reserved"})
        ):
            raise PlanMismatch("pending_status", "请限定待分配或已预留任务查询待进驻量。")
    if _ANIMALS.search(question) and not has_animals:
        raise PlanMismatch("animal_unit", "请核对动物只数的来源及单位。")
    if _ANIMALS.search(question) and re.search(r"总共|一共|合计|总计|总量", question) and not animal_sum:
        raise PlanMismatch("animal_total", "请在分页前汇总所选范围的动物只数。")
    if _CAGES.search(question) and not has_cages:
        raise PlanMismatch("cage_unit", "请核对笼数的来源及单位。")


def prepare_queries(question, requests):
    """Use the same compiler as execution before inspecting or enriching any model input."""
    if not isinstance(requests, list) or not 1 <= len(requests) <= 4:
        raise QueryError("一次可执行一至四项业务查询")
    for request in requests:
        Query(request)
    _check_question(question, requests)
    prepared = []
    for request in requests:
        metrics = list(request.get("metrics", []))
        covered = {m["field"] for m in metrics if m["op"] == "countMissing"}
        names = {key.casefold() for key in [*request.get("groupBy", ()), *(m["as"] for m in metrics)]}
        for metric in request.get("metrics", ()):
            if metric["op"] not in _VALUE_OPS or metric["field"] in covered:
                continue
            if len(names) >= MAX_COLUMNS:
                raise PlanMismatch("coverage_capacity", "请减少单项统计指标，以便同时核实缺项。")
            alias = "missingValue"
            while alias.casefold() in names:
                alias += "_"
            metrics.append({"op": "countMissing", "field": metric["field"], "as": alias})
            names.add(alias.casefold())
            covered.add(metric["field"])
        prepared.append({**request, "metrics": metrics} if metrics else request)
    return prepared


def _value_text(value, field, *, dataset=None, path=None):
    if value is None or value == "":
        return "未登记"
    if dataset == "system_users" and path == "active":
        return "是（已启用）" if value else "否（已停用）"
    if dataset == "system_users" and path == "canLockBilling":
        return "是（有结算锁定权限）" if value else "否（无结算锁定权限）"
    if dataset and path:
        origin = dataset
        parts = path.split(".")
        for step in parts[:-1]:
            origin = DATASETS[origin].relations[step].dataset
        if label := _POLICY_MEANINGS.get((origin, parts[-1]), {}).get(value) or display_value(dataset, path, value):
            return label
    if field.kind == "money":
        return f"¥{value:,.2f}"
    if field.kind == "boolean":
        return "是" if value else "否"
    if field.kind in {"integer", "number"} and (unit := field_unit(field)) in _DISPLAY_UNITS:
        return f"{value} {unit}"
    if field.label == "设施":
        return FACILITY_LABELS.get(value, str(value))
    text = str(value)
    return text if len(text) <= 96 else text[:95] + "…"


def _metric_text(dataset, metric, row, missing_fields, question=""):
    op, field = metric["op"], metric.get("field")
    value = row[metric["as"]]
    spec = _field(dataset, field) if field else None
    if op == "count":
        if not spec and (dataset == "intake_receipts" or re.search(r"(?:多少|几)次|次数", question)):
            return f"{DATASETS[dataset].label}共 {value} 次"
        if dataset == "quantity_sheets" and (not field or field == "id"):
            return f"符合条件的数量统计表有 {value} 张"
        if not spec and dataset == "slots":
            return f"符合条件的笼位有 {value} 个"
        return f"{spec.label + '有值的记录' if spec else DATASETS[dataset].label} {value} 条"
    if op == "countDistinct":
        if dataset == "occupancies" and field == "slotId":
            return f"占用 {value} 个笼位"
        return f"不同的{spec.label}共 {value} 项"
    if op == "countMissing":
        if not value:
            return ""
        if dataset == "occupancies" and field == "animalCount":
            return f"{value} 个笼位未填只数"
        return f"{value} 条记录缺少{spec.label}"
    if value is None:
        return f"{spec.label}待核实"
    temporal = spec.kind in {"date", "month"} or spec.label.endswith("时间")
    operation = {
        "sum": "已知小计" if field in missing_fields else "合计",
        "min": "最早为" if temporal else "已登记最低值",
        "max": "最晚为" if temporal else "已登记最高值",
    }
    if (
        dataset == "intake_receipts"
        and field == "cardCount"
        and op == "sum"
        and question
        and not re.search(r"笼卡|卡片|几张|多少张", question)
    ):
        return f"实际接收{operation[op]} {value} 笼"
    return f"{spec.label}{operation[op]} {_value_text(value, spec)}"


def _grouped_entity(groups):
    """An identity plus its own label describe one grouping dimension."""
    if len(groups) != 2:
        return None
    for key, label in (groups, reversed(groups)):
        owner, _, leaf = key.rpartition(".")
        other, _, name = label.rpartition(".")
        if owner == other and leaf == "id" and name in {"name", "displayName", "batchNo", "title", "code"}:
            return key, label
    return None


def _describe_rows(request, rows, paged, shape, question, matched_count=None):
    dataset = request["dataset"]
    spec = DATASETS[dataset]
    metrics, groups = request.get("metrics", ()), request.get("groupBy", ())
    selected = request.get("select", spec.key)
    if not rows:
        if request.get("offset", 0):
            return f"本页没有{spec.label}记录。", "unknown", []
        return f"{spec.label}没有匹配记录。", "empty", []
    if not metrics and not groups:
        scope = "本页列出"
        available = [path for path in selected if path not in spec.key and not path.endswith("Id")]
        fields = [path for path in shape.fields if path in selected] or (available or list(selected))[:3]
        gaps = [_field(dataset, path).label for path in fields if any(row[path] in (None, "") for row in rows)]
        details = []
        for row in rows[:5]:
            details.append(
                "，".join(
                    f"{_field(dataset, path).label}为{_value_text(row[path], _field(dataset, path), dataset=dataset, path=path)}"
                    for path in fields
                )
            )
        rank = request.get("extreme")
        if rank and matched_count is not None:
            field = rank["field"]
            direction = "最早" if rank["op"] == "min" else "最晚"
            date_value = rows[0].get(field)
            date_text = f"为 {date_value}" if date_value else ""
            lead = f"{direction}{_field(dataset, field).label}{date_text}，符合该日期的记录共 {matched_count} 条，"
            tail = ""
        else:
            lead, tail = "", f"{scope} {len(rows)} 条{spec.label}记录。"
        summary = lead + "；".join(details) + "。"
        if len(rows) > 5:
            summary += "其余记录见明细。"
        return summary + tail, "partial" if gaps else "complete", gaps

    missing_counters = {m["field"]: m["as"] for m in metrics if m["op"] == "countMissing"}
    value_metrics = [m for m in metrics if m["op"] in _VALUE_OPS]
    if (
        not groups
        and value_metrics
        and all(rows[0][m["as"]] is None and rows[0][missing_counters[m["field"]]] == 0 for m in value_metrics)
    ):
        return f"{spec.label}没有匹配记录。", "empty", []
    missing = [field for field, alias in missing_counters.items() if any(row[alias] for row in rows)]
    visible_metrics = [m for m in metrics if m["op"] != "countMissing"]
    entity = _grouped_entity(groups)
    if (len(groups) == 1 and len(rows) > 1 or entity) and len(visible_metrics) == 1 and not missing:
        group = entity[1] if entity else groups[0]
        metric = visible_metrics[0]
        op, source = metric["op"], metric.get("field")
        if op in {"count", "sum"} and all(row[metric["as"]] is not None for row in rows):
            label = _field(dataset, source).label if source else spec.label
            label += "合计" if op == "sum" else "记录数"
            values = []
            for row in rows[:6]:
                name = _value_text(row[group], _field(dataset, group), dataset=dataset, path=group)
                if entity and (
                    paged or row[group] in (None, "") or sum(item[group] == row[group] for item in rows) > 1
                ):
                    identity = _value_text(row[entity[0]], _field(dataset, entity[0]))
                    name += f"（{identity}）"
                value = (
                    f"{row[metric['as']]} 条"
                    if op == "count"
                    else _value_text(row[metric["as"]], _field(dataset, source))
                )
                values.append(f"{name} {value}")
            text = f"按{_field(dataset, group).label}统计{label}，" + "，".join(values) + "。"
            if len(rows) > 6 or paged:
                text += "其余分组可在依据中查看。"
            return text, "complete", []
    lines = []
    for row in rows[:6]:
        row_missing = {field for field, alias in missing_counters.items() if row[alias]}
        measures = [part for m in metrics if (part := _metric_text(dataset, m, row, row_missing, question))]
        if not measures and metrics:
            measures = ["所查字段均无缺项"]
        group = "、".join(
            f"{_field(dataset, path).label}为{_value_text(row[path], _field(dataset, path), dataset=dataset, path=path)}"
            for path in groups
        )
        lines.append("，".join(filter(None, [group, *measures])))
    if len(rows) > 6 or paged:
        lines.append("其余分组可在依据中查看" if len(rows) > 6 or request.get("offset", 0) == 0 else "仅显示当前页分组")
    return (
        "。".join(lines) + "。",
        "partial" if missing else "complete",
        [_field(dataset, path).label for path in missing],
    )


# Only these fixed business definitions can describe a filter to the remote reviewer.
# Names, IDs, amounts and arbitrary stored or model-supplied strings stay local.
_POLICY_MEANINGS = {
    ("slots", "available"): {True: "可用笼位", False: "不可用笼位"},
    ("occupancies", "status"): {"active": "在用", "reserved": "预留", "ended": "已结束"},
    ("placement_tasks", "status"): {
        "pending": "待分配",
        "reserved": "已预留",
        "active": "已进驻",
        "cancelled": "已取消",
    },
    ("system_users", "active"): {True: "账号启用", False: "账号停用"},
    ("inspection_findings", "status"): {
        "pending": "待处理",
        "in_progress": "处理中",
        "pending_recheck": "待复查",
        "resolved": "已结案",
    },
    ("quarantine_batches", "completed"): {True: "检疫整批完成", False: "检疫尚未整批完成"},
    ("receptions", "registrationStatus"): {
        "confirmed": "来源版本已确认",
        "stale": "来源版本已更新",
        "unconfirmed": "尚未确认",
    },
}


def _field_filters(dataset, filters):
    result = []
    for item in filters:
        description = {"field": item["field"], "op": item["op"]}
        vocabulary = _POLICY_MEANINGS.get((dataset, item["field"]))
        if vocabulary and item["op"] in {"eq", "ne", "in"}:
            values = item["value"] if item["op"] == "in" else [item["value"]]
            if all(value in vocabulary for value in values):
                description["meaning"] = [vocabulary[value] for value in values]
        result.append(description)
    return result


def _order_metadata(request):
    # Validated sort keys are schema fields or user-defined metric aliases.
    metrics = {m["as"]: {k: m[k] for k in ("op", "field") if k in m} for m in request.get("metrics", ())}
    return [
        {**metrics.get(item["field"], {"field": item["field"]}), "direction": item.get("direction", "asc")}
        for item in request.get("orderBy", ())
    ]


def _date_basis(dataset, filters):
    notes = []
    operators = {"eq": "为", "gte": "自", "gt": "晚于", "lte": "截至", "lt": "早于"}
    for item in filters:
        field = _field(dataset, item["field"])
        op = item["op"]
        if field.kind not in {"date", "month"} and not field.label.endswith("时间") and op != "during":
            continue
        if op == "during":
            start, end = item["value"]
            if start is None:
                notes.append(f"{field.label}截至 {end}")
            elif end is None:
                notes.append(f"{field.label}自 {start}")
            else:
                notes.append(f"{field.label} {start} 至 {end}")
        elif op == "in":
            notes.append(f"{field.label}为 " + "、".join(item["value"]))
        elif op in operators:
            notes.append(f"{field.label}{operators[op]} {item['value']}")
        else:
            notes.append("按" + field.label + "筛选")
    return notes


def public_results(requests, results):
    """Keep coverage probes out of the result table and its published column contract."""
    visible = []
    for request, result in zip(requests, results, strict=True):
        metrics = request.get("metrics", ())
        if not metrics:
            visible.append(result)
            continue
        keys = {*request.get("groupBy", ()), *(metric["as"] for metric in metrics)}
        columns = [column for column in result["columns"] if column["key"] in keys]
        if len(columns) == len(result["columns"]):
            visible.append(result)
            continue
        visible.append(
            {
                **result,
                "columns": columns,
                "rows": [{k: v for k, v in row.items() if k in keys} for row in result["rows"]],
            }
        )
    return visible


def selected_record_answer(question, reply):
    """Summarize only the projections returned by the authorized record lookup."""
    if len(reply.get("results", ())) != 1:
        return reply
    result = reply["results"][0]
    if len(result.get("rows", ())) != 1:
        return reply
    dataset = result["dataset"]
    selected = [c["key"] for c in result["columns"]]
    wanted = amount_fields(question, dataset, selected)
    if not wanted and not amount_components(question):
        return reply
    absent = [p for p in wanted if p not in selected]
    if absent or not wanted:
        field = "、".join(_field(dataset, p).label for p in absent) or "所问的分项金额"
        return {
            **reply,
            "answer": f"这条记录返回的字段还无法核实{field}。",
            "evidence": {
                "basis": DATASETS[dataset].label,
                "completeness": "unknown",
                "detailMode": "expanded",
                "missing": [f"{field}尚未核实。"],
            },
        }
    # Only values already returned after reference authorization can appear here.
    row = result["rows"][0]
    parts = [f"{_field(dataset, p).label}为{_value_text(row[p], _field(dataset, p))}" for p in wanted]
    missing = [_field(dataset, p).label for p in wanted if row[p] is None]
    evidence = {
        "basis": DATASETS[dataset].label,
        "items": [
            {
                "label": _field(dataset, p).label,
                "basis": f"读取所选{DATASETS[dataset].label}记录的{_field(dataset, p).label}字段。",
                "unit": "元",
                "resultIndexes": [0],
            }
            for p in wanted
        ],
        "completeness": "partial" if missing else "complete",
        "detailMode": "expanded",
    }
    if missing:
        evidence["missing"] = ["尚未登记：" + "、".join(missing)]
    return {**reply, "answer": "，".join(parts) + "。", "evidence": evidence}


def _scope_labels(dataset, filters):
    labels = _date_basis(dataset, filters)
    for condition in filters:
        field, op = condition["field"], condition["op"]
        if op in {"in", "eq", "ne"}:
            values = condition["value"] if op == "in" else [condition["value"]]
            meanings = [display_value(dataset, field, value) for value in values]
            if meanings and all(meanings):
                operator = "排除" if op == "ne" else ""
                labels.append(f"{_field(dataset, field).label} {operator}" + "、".join(dict.fromkeys(meanings)))
                continue
        if op not in {"eq", "person"}:
            continue
        value = condition["value"]
        meaning = _POLICY_MEANINGS.get((dataset, field), {}).get(value)
        if meaning:
            labels.append(meaning)
        elif (dataset == "feedback" and field == "number") or (
            dataset in {"feedback_attachments", "feedback_comments", "feedback_encounters"}
            and field == "feedback.number"
        ):
            labels.append(f"站内编号 {value}")
        elif field in {"roomId", "room.id"}:
            labels.append("已选饲养间")
        elif field in {"roomName", "room.name", "facility", "room.facility", "pi", "owner", "iacuc", "species"}:
            spec = _field(dataset, field)
            labels.append(f"{spec.label} {_value_text(value, spec)}")
    return labels


def query_outcome(requests, results, *, question="", expectation=None, periods=(), today=None, output_requests=None):
    """Only the third return value may leave the site. Its vocabulary is validated query metadata."""
    answers, supplemental, reviews, missing, sources, statuses = [], [], [], [], [], []
    declarations = resolve_output_shapes(expectation, requests if output_requests is None else output_requests)
    scope_labels, items = [], []
    for index, (request, result, declared) in enumerate(zip(requests, results, declarations, strict=True)):
        dataset = request["dataset"]
        spec = DATASETS[dataset]
        paged = result["nextOffset"] is not None or request.get("offset", 0) > 0
        shape = shape_for("" if isinstance(expectation, QueryShapes) else question, request, declared)
        text, status, gaps = _describe_rows(request, result["rows"], paged, shape, question, result.get("matchedCount"))
        # Names in coverage are validated catalog fields. Values, row text,
        # model-chosen aliases and local filter labels never go to the reviewer.
        output = (
            set(request.get("select", spec.key))
            if not (request.get("groupBy") or request.get("metrics"))
            else {
                *request.get("groupBy", ()),
                *(m["field"] for m in request.get("metrics", ()) if "field" in m and m["op"] != "countMissing"),
            }
        )
        operation_matches = (
            shape.operation in {"", "list"}
            or shape.operation == "compare"
            and bool(request.get("groupBy"))
            or any(
                m["op"] == shape.operation or shape.operation == "count" and counts_records(request, question)
                for m in request.get("metrics", ())
            )
        )
        computed = {(m["op"], m.get("field")) for m in request.get("metrics", ())}
        for op, field in declared.metric_targets:
            if (op, field) in computed and op == "countMissing":
                output.add(field)
                operation_matches = operation_matches or shape.operation == "count"
        rendered = operation_matches and set(shape.fields) <= output and set(declared.metric_targets) <= computed
        if (len(requests) == 1 or isinstance(expectation, QueryShapes)) and not rendered:
            raise PlanMismatch("answer_field", "尚未在答复中涵盖所问字段或统计指标。")
        coverage = {"rendered": rendered, "fields": list(shape.fields)}
        if declared.metric_targets:
            coverage["metricTargets"] = [
                {"op": op, **({"field": field} if field else {})} for op, field in declared.metric_targets
            ]
        if shape.operation:
            coverage["operation"] = shape.operation
        if independently_matched_unit(request, shape, question):
            coverage["unitMatched"] = True
        period_match = matched_periods(request, periods, question)
        if not periods:
            period_match = relative_rank_matches(request, question, declared, today)
        if period_match is not None:
            coverage["periodMatched"] = period_match
        labels = _scope_labels(dataset, request.get("filters", ()))
        scope_labels.extend(labels)
        statuses.append(status)
        if dataset == "feeding_fee_monthly" and "pi" not in [*request.get("select", ()), *request.get("groupBy", ())]:
            persons = [
                item["value"]
                for item in request.get("filters", ())
                if item["field"] == "pi" and item["op"] in {"person", "eq"}
            ]
            if persons:
                text = f"{'、'.join(persons)}，{text}"
        (answers if rendered else supplemental).append(text)
        missing.extend(gaps)
        basis = f"{spec.label}（{spec.grain}）"
        dates = _date_basis(dataset, request.get("filters", ()))
        for relation in request.get("whereRelated", ()):
            related_dataset = spec.relations[relation["relation"]].dataset
            dates.extend(
                f"关联{DATASETS[related_dataset].label}的{note}"
                for note in _date_basis(related_dataset, relation.get("filters", ()))
            )
        if dates:
            basis += "，" + "，".join(dict.fromkeys(dates))
        sources.append(basis)
        public_request = output_requests[index] if output_requests is not None else request
        items.extend(query_items(public_request, index, question, dates, labels))
        reviews.append(
            {
                "dataset": dataset,
                "select": list(request.get("select", ())),
                "groupBy": list(request.get("groupBy", ())),
                "metrics": [{k: m[k] for k in ("op", "field") if k in m} for m in request.get("metrics", ())],
                "filters": _field_filters(dataset, request.get("filters", ())),
                "orderBy": _order_metadata(request),
                **({"extreme": request["extreme"]} if "extreme" in request else {}),
                "whereRelated": [
                    {
                        "relation": r["relation"],
                        "filters": _field_filters(spec.relations[r["relation"]].dataset, r.get("filters", ())),
                    }
                    for r in request.get("whereRelated", ())
                ],
                "coverage": "partial" if paged and status == "complete" else status,
                "answerCoverage": coverage,
                "window": "page" if paged else "all",
                "missingFields": gaps,
            }
        )
    if not answers:
        raise PlanMismatch("answer_field", "查询尚未给出所问结果，请核对统计指标和展示字段。")
    status = "partial" if "partial" in statuses or len(set(statuses)) > 1 else statuses[0]
    paged = any(review["window"] == "page" for review in reviews)
    evidence = {
        "basis": "。".join(dict.fromkeys(sources)),
        "items": items,
        "completeness": "partial" if paged and status == "complete" else status,
        "dataCompleteness": status,
        "coverage": "paged" if paged else "complete",
        "detailMode": "collapsed" if any(r.get("metrics") or r.get("groupBy") for r in requests) else "expanded",
    }
    if scope_labels:
        evidence["scopeLabels"] = list(dict.fromkeys(scope_labels))[:8]
    if missing:
        evidence["missing"] = ["未完整登记：" + "、".join(dict.fromkeys(missing))]
    return (
        " ".join(
            answers if any(item["answerCoverage"].get("operation") for item in reviews) else [*answers, *supplemental]
        ),
        evidence,
        {"queries": reviews},
    )
