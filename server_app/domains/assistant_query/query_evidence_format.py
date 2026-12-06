"""Display validated filter and ordering metadata for query evidence."""

from .provenance import catalog_field as _field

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
