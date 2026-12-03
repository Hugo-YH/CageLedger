"""Describe the business records supporting a conclusion, for the local answer only."""

import re

from .query import DATASETS


def catalog_field(dataset, path):
    spec = DATASETS[dataset]
    *relations, key = path.split(".")
    for relation in relations:
        spec = DATASETS[spec.relations[relation].dataset]
    return spec.fields[key]


def field_unit(field):
    if field.kind == "money":
        return "元"
    if field.kind == "date" or field.label.endswith("日期"):
        return "日期"
    if field.kind == "month":
        return "月"
    if field.label.endswith("时间"):
        return "时间"
    if "只数" in field.label or "动物结余" in field.label:
        return "只"
    if "笼卡数" in field.label:
        return "张"
    if "笼数" in field.label:
        return "笼"
    if "人数" in field.label:
        return "人"
    if field.label.endswith(("次数", "天数")):
        return "次" if field.label.endswith("次数") else "天"
    units = {
        "份数": "份",
        "秒数": "秒",
        "页数": "页",
        "行数": "行",
        "列数": "列",
        "分值": "分",
        "发现数": "条",
        "实际计费数量": "见原表计费单位",
        "新增数量": "见原表计量单位",
        "减少数量": "见原表计量单位",
    }
    for suffix, unit in units.items():
        if field.label.endswith(suffix):
            return unit
    return "数值" if field.kind in {"integer", "number"} else "原字段值"


def _item(label, basis, unit, indexes, period=""):
    return {
        "label": label,
        "basis": basis,
        "unit": unit,
        **({"period": period} if period else {}),
        **({"resultIndexes": indexes} if indexes else {}),
    }


def query_items(request, index, question, dates, scope_labels):
    """Build from the displayed, validated projection; internal coverage probes stay private."""
    dataset = request["dataset"]
    spec = DATASETS[dataset]
    basis = f"{spec.label}（{spec.grain}）"
    filters = [label for label in scope_labels if label not in dates]
    if filters:
        basis += "，" + "、".join(filters)
    if groups := request.get("groupBy"):
        basis += "，按" + "、".join(catalog_field(dataset, g).label for g in groups) + "分组"
    period = "；".join(dict.fromkeys(dates))

    if not request.get("metrics"):
        if extreme := request.get("extreme"):
            field = catalog_field(dataset, extreme["field"])
            label = field.label + ("最小值" if extreme["op"] == "min" else "最大值") + "对应的记录"
            basis += "，在完整筛选范围内取极值，保留所有并列记录"
        else:
            label = spec.label + "明细"
        return [_item(label, basis, "条", [index], period)]

    items = []
    for metric in request["metrics"]:
        op = metric["op"]
        field = catalog_field(dataset, metric["field"]) if metric.get("field") else None
        if op == "count":
            label = f"{field.label}有值的记录数" if field else spec.label + "数量"
            unit = "条"
            if field is None:
                if dataset == "intake_receipts" or re.search(r"(?:多少|几)次|次数", question):
                    unit = "次"
                elif dataset == "quantity_sheets":
                    unit = "张"
                elif dataset == "slots":
                    unit = "个笼位"
            if dataset == "quantity_sheets" and metric.get("field") == "id":
                unit = "张"
            rule = f"统计{field.label}有值的记录" if field else "统计全部匹配记录"
        elif op == "countMissing":
            label, unit, rule = field.label + "缺项数", "条", f"统计未登记{field.label}的记录"
        elif op == "countDistinct":
            unit = "个笼位" if dataset == "occupancies" and metric["field"] == "slotId" else "项"
            label, rule = field.label + "去重数", f"按{field.label}去重计数"
        else:
            operation = {"sum": "合计", "min": "最小值", "max": "最大值"}[op]
            label, unit = field.label + operation, field_unit(field)
            if (
                dataset == "intake_receipts"
                and metric.get("field") == "cardCount"
                and not re.search(r"笼卡|卡片|几张|多少张", question)
            ):
                label, unit = "实际接收笼数" + operation, "笼"
            rule = f"取已登记的{field.label}{operation}"
        items.append(_item(label, f"{basis}，{rule}。", unit, [index], period))
    return items


def _summary_indexes(reply, dataset):
    return [i for i, result in enumerate(reply["results"]) if result["dataset"] == dataset]


def with_business_evidence(reply):
    """Attach source notes to legacy-shaped domain summaries without querying any further data."""
    summary = reply.get("summary")
    if reply.get("evidence") or not summary or reply.get("clarification"):
        return reply
    groups, period = summary["groups"], summary["period"]
    if summary["kind"] == "current_animals":
        ledger = summary.get("source") == "quantity_sheets"
        source = "数量统计表" if ledger else "笼位图"
        indexes = _summary_indexes(reply, "quantity_sheets" if ledger else "occupancies")
        as_of = "截至 " + period["asOf"]
        if ledger and period.get("month"):
            as_of = f"{period['month']} 月表，{as_of}"
        cages = "各张表截至查询日最后登记的笼数结余相加。" if ledger else "按在用占用记录的笼位去重计数。"
        animals = "各张表截至查询日最后登记的只数结余相加。" if ledger else "汇总在用笼位中已登记的动物只数。"
        items = [
            _item(source + "笼数", source + "，" + cages, "笼", indexes, as_of),
            _item(source + "动物只数", source + "，" + animals, "只", indexes, as_of),
        ]
        incomplete = any(g.get("missingCageCount") or g.get("missingCount") or g.get("missingCages") for g in groups)
    elif summary["kind"] == "feeding_fee":
        source = "月度饲养费"
        fee_rows = [row for group in groups for row in group["rows"]]
        recorded_sources = {row.get("source") for row in fee_rows}
        sources = [
            text for key, text in (("frozen", "冻结账单"), ("live", "数量统计表逐日核算")) if key in recorded_sources
        ]
        basis = "、".join(sources) if sources else "查询月份内的费用来源记录"
        months = "、".join(period["months"])
        if period.get("cutoff"):
            months += "，截至 " + period["cutoff"]
        indexes = _summary_indexes(reply, "feeding_fee_monthly")
        items = [
            _item(label, f"{basis}，按月份和原始负责人组合汇总{label}。", "元", indexes, months)
            for label in ("产生额", "单位支持额", "应缴额")
        ]
        incomplete = any(row["status"] != "ready" for row in fee_rows)
    else:
        return reply
    return {
        **reply,
        "evidence": {
            "basis": source,
            "items": items,
            "completeness": ("partial" if incomplete else "complete") if groups else "empty",
        },
    }
