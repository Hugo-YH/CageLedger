"""Execute full-scope comparison aggregates and attach their local evidence."""

from dataclasses import dataclass, field
from decimal import Decimal

from server_app.domains.billing.monthly_summary import FACILITY_LABELS

from .arrival_records import arrival_counts
from .comparison_fees import fee_period
from .comparison_measures import DIMS, describe_key, wants_percent
from .grounding import period_filters
from .model import QueryError
from .provenance import catalog_field
from .query import MAX_ROWS, Query, execute_pageable, in_room


@dataclass
class Values:
    total: float | int | None
    missing: int
    rows: int
    groups: dict = field(default_factory=dict)
    all_groups: bool = True
    known: float | int | None = None


def _stats(row, key):
    count = row["records"]
    missing = row.get(key + "_missing", 0)
    value = row[key]
    return Values(value if not missing else None, missing, count, known=value)


def _metrics(keys):
    metrics = [{"op": "count", "as": "records"}]
    for key in keys:
        metric = describe_key(key)
        if metric.field:
            metrics.extend(
                [
                    {"op": "sum", "field": metric.field, "as": key},
                    {"op": "countMissing", "field": metric.field, "as": key + "_missing"},
                ]
            )
        else:
            metrics.append({"op": "count", "as": key})
    return metrics


def _table(metric, period, keys, rows, *, group=None):
    columns = ([{"key": "group", "label": DIMS[group], "type": "text"}] if group else []) + [
        {"key": key, "label": describe_key(key).title, "type": "money" if describe_key(key).unit == "元" else "integer"}
        for key in keys
    ]
    return {
        "dataset": metric.dataset,
        "label": metric.title + " · " + span(period),
        "grain": "所选期间已核实统计",
        "columns": columns,
        "rows": rows,
        "nextOffset": None,
    }


def span(period):
    left, right = period.start.isoformat(), period.end.isoformat()
    return left if left == right else left + " 至 " + right


def _room_values(conn, check, room, period, keys):
    total, gaps, _, _, _ = arrival_counts(conn, check, room, period.start, "all", None, limit=0, receipt_period=period)
    output = {}
    for key in keys:
        if key == "receipt_events":
            value, missing = total.receipts, any(k not in {"只数", "笼数"} for k in gaps)
        elif key == "receipt_cages":
            value, missing = total.cages, any(k != "只数" for k in gaps)
        else:
            value, missing = total.animals, bool(gaps)
        output[key] = Values(
            None if missing else value, int(missing), total.receipts, known=value if value or not missing else None
        )
    return output


def _summary_table(metric, period, keys, stats, whole_months=None):
    row = {key: stats[key].total for key in keys}
    result = _table(metric, period, keys, [row])
    for key in keys:
        data, m = stats[key], describe_key(key)
        for suffix, label, kind, value in (
            ("_known", "已核实小计", "money" if m.unit == "元" else "integer", data.known),
            ("_missing", "待核实项", "integer", data.missing),
        ):
            name = key + suffix
            row[name] = value
            result["columns"].append({"key": name, "label": m.title + label, "type": kind})
    row["records"] = stats[keys[0]].rows
    result["columns"].append({"key": "records", "label": "对应业务记录数", "type": "integer"})
    if whole_months:
        result["columns"].append({"key": "wholeMonths", "label": "已核实冻结整月分项", "type": "text"})
        row["wholeMonths"] = "、".join(f"{month}：{amount:,.2f} 元" for month, amount in whole_months.items())
    return result


def collect_period(
    conn,
    check,
    access,
    catalog,
    keys,
    period,
    filters,
    related,
    dimension,
    room,
    context,
    *,
    include_month_context=True,
):
    metric = describe_key(keys[0])
    basis = catalog[metric.dataset].label
    if metric.dataset == "feeding_fee_monthly":
        if room or related:
            raise QueryError("跨房间饲养费不能按当前房间或这组关联条件核算。")
        whole_months = {} if include_month_context else None
        values, groups, note, basis = fee_period(
            conn, check, period, metric.field, filters, context, whole_months=whole_months
        )
        if not include_month_context and "冻结账单仅能核实整月金额" in note:
            note = "冻结账单只提供整月金额，无法核实指定日期内的合计。"
        value, missing, rows, known = values
        total = Values(value, missing, rows, known=known)
        total.groups = {group: v for group, (v, _, _) in groups.items()}
        total.all_groups = len(total.groups) <= MAX_ROWS
        sample = _summary_table(metric, period, keys, {keys[0]: total}, whole_months)
        tables = [sample]
        if dimension:
            tables.append(
                _table(
                    metric,
                    period,
                    keys,
                    [{"group": gr, keys[0]: v} for gr, v in list(total.groups.items())[:MAX_ROWS]],
                    group=dimension,
                )
            )
        return {keys[0]: total}, tables, basis, [note] if note else []
    if metric.dataset == "intake_receipts" and dimension == "room" and not room:
        raise QueryError("同一接收批次可分到多个饲养间。请指定饲养间，我可以按逐笼归属核对该房间的两期变化。")
    if room and metric.dataset == "intake_receipts":
        if filters or related or dimension not in (None, "room"):
            raise QueryError("目前能按接收记录核对该房间的合计；这些附加条件还无法按逐笼归属核实。")
        stats = _room_values(conn, check, room, period, keys)
        tables = [_summary_table(metric, period, keys, stats)]
        if dimension:
            for value in stats.values():
                value.groups = {room["name"]: value.total}
            tables.append(
                _table(
                    metric,
                    period,
                    keys,
                    [{"group": room["name"], **{key: value.total for key, value in stats.items()}}],
                    group=dimension,
                )
            )
        return (
            stats,
            tables,
            "实际接收日期、逐笼任务归属与有效接收登记",
            [],
        )
    criteria = [*filters, *period_filters(metric.dataset, metric.date_field, period)]
    base = {
        "dataset": metric.dataset,
        "filters": criteria,
        "metrics": _metrics(keys),
        **({"whereRelated": related} if related else {}),
    }
    base = in_room(base, room["id"] if room else None)

    def run(request):
        result = execute_pageable(Query(request, catalog), conn, check, {}, access)
        labels = {k: describe_key(k).title for k in keys}
        for col in result["columns"]:
            col["label"] = labels.get(col["key"], col["label"])
        result["label"] += " · " + span(period)
        return result

    result = run(base)
    rows = result["rows"]
    values = {key: _stats(rows[0], key) for key in keys}
    tables = [result]
    if dimension:
        path = metric.groups[dimension]
        grouped = run({**base, "groupBy": [path], "limit": MAX_ROWS})
        tables.append(grouped)
        for key, summary in values.items():
            summary.all_groups = grouped["nextOffset"] is None
            summary.groups = {r[path]: _stats(r, key).total for r in grouped["rows"]}
    return values, tables, basis, []


def _number(value):
    if value is None:
        return "待核实"
    return f"{value:,.2f}".rstrip("0").rstrip(".") if isinstance(value, float | Decimal) else f"{value:,}"


def render_single_period(keys, period, side, labels):
    values, tables, source, notes = side
    facts, items, gaps = [], [], list(notes)
    for key in keys:
        metric, value = describe_key(key), values[key]
        facts.append(
            f"{metric.title}为 {_number(value.total)} {metric.unit}"
            if value.total is not None
            else f"{metric.title}待核实"
        )
        if value.total is None:
            gaps.append(
                "没有对应期间的业务记录。" if not value.rows else f"{metric.title}有 {value.missing} 项待核实。"
            )
        field = catalog_field(metric.dataset, metric.date_field).label
        rule = "逐条计数" if not metric.field else f"合计{catalog_field(metric.dataset, metric.field).label}"
        items.append(
            {
                "label": metric.title,
                "unit": metric.unit,
                "basis": f"{source}，按{field}取数并{rule}。",
                "period": span(period),
                "resultIndexes": [0],
            }
        )
    if all(value.total is None for value in values.values()):
        facts.append("要改查有完整登记的期间吗？")
    return {
        "answer": "，".join([*labels, span(period), *facts]) + "。" + "".join(gaps),
        "results": tables,
        "evidence": {
            "basis": source,
            "scopeLabels": [*labels, span(period)],
            "items": items,
            "completeness": "partial" if gaps else "complete",
            **({"missing": gaps} if gaps else {}),
        },
    }


def _delta(a, b):
    return Decimal(str(a)) - Decimal(str(b))


def _breakdown(left, right, dimension, unit, *, allow_absent):
    if not (left.all_groups and right.all_groups):
        return "分组明细超过一页，尚未核实各组的完整增减", False
    if not allow_absent and left.groups.keys() != right.groups.keys():
        return "部分负责人组合只在其中一期有费用记录，无法核实其两期差额", False
    changes = []
    for key in left.groups.keys() | right.groups.keys():
        a, b = left.groups.get(key, 0), right.groups.get(key, 0)
        if a is None or b is None:
            return "部分分组缺少登记值，暂时无法完整分解差额", False
        delta = _delta(a, b)
        if delta:
            title = (FACILITY_LABELS.get(key, key) if dimension == "facility" else key) or f"{DIMS[dimension]}未登记"
            changes.append((str(title), delta))
    if not changes:
        return "按" + DIMS[dimension] + "核对，各组均无已核实差额", True
    changes.sort(key=lambda pair: (-abs(pair[1]), pair[0]))
    pieces = [f"{name}{'增加' if value > 0 else '减少'} {_number(abs(value))} {unit}" for name, value in changes[:5]]
    if len(changes) > 5:
        pieces.append(f"其余 {len(changes) - 5} 组净变化 {_number(sum(c[1] for c in changes[5:]))} {unit}")
    grouped = "按" + DIMS[dimension] + "核对，" + "，".join(pieces)
    if any(value for name, value in changes if name == f"{DIMS[dimension]}未登记"):
        return grouped + f"，缺少{DIMS[dimension]}的部分无法归到具体对象", False
    return grouped, True


def render(question, keys, pair, sides, dimension, *, scope_labels=()):
    results = []
    items = []
    notes = []
    headlines, details = [], []
    missing = []
    indexes = []
    for _, tables, _, warnings in sides:
        indexes.append(list(range(len(results), len(results) + len(tables))))
        results.extend(tables)
        notes.extend(warnings)
    for key in keys:
        metric = describe_key(key)
        left, right = (s[0][key] for s in sides)
        pieces = []
        for index, (data, period, (_, _, basis, _)) in enumerate(zip((left, right), pair, sides, strict=True)):
            value = data.total
            if value is None:
                why = "未查到该期间的业务记录" if data.rows == 0 else f"有 {data.missing} 项待核实"
                missing.append(f"{span(period)}的{metric.title}：{why}。")
                pieces.append(
                    f"已核实小计 {_number(data.known)} {metric.unit}，{why}" if data.known is not None else why
                )
            else:
                pieces.append(f"{_number(value)} {metric.unit}")
            field = catalog_field(metric.dataset, metric.date_field).label
            aggregation = f"合计{catalog_field(metric.dataset, metric.field).label}" if metric.field else "逐条计数"
            scope = "、".join(scope_labels)
            items.append(
                {
                    "label": metric.title + "（" + ("比较期" if index == 0 else "参照期") + "）",
                    "basis": f"{basis}，按{field}取数，{aggregation}" + (f"，{scope}" if scope else "") + "。",
                    "period": span(period),
                    "unit": metric.unit,
                    "resultIndexes": indexes[index][:1],
                }
            )
        details.append(f"{metric.title}，{span(pair[0])} 为 {pieces[0]}，{span(pair[1])} 为 {pieces[1]}。")
        if None in (left.total, right.total):
            headline = metric.title + "差额待核实"
        else:
            delta = _delta(left.total, right.total)
            change = f"{'增加' if delta > 0 else '减少'} {_number(abs(delta))} {metric.unit}" if delta else "持平"
            headline = metric.title + change
            if wants_percent(question):
                headline += (
                    "，参照期为零，增长率无定义"
                    if right.total == 0
                    else f"，变动率 {_number(100 * delta / Decimal(str(right.total)))}%"
                )
                items.append(
                    {
                        "label": metric.title + "变动率",
                        "basis": "差额除以参照期再乘百分之百。参照期为零时无定义。",
                        "period": f"{span(pair[0])} 对比 {span(pair[1])}",
                        "unit": "%",
                        "resultIndexes": [indexes[0][0], indexes[1][0]],
                    }
                )
        headline += f"（比较期{pieces[0]}，参照期{pieces[1]}）"
        periods = f"{span(pair[0])} 对比 {span(pair[1])}"
        items.append(
            {
                "label": metric.title + "差额",
                "basis": "比较期减参照期。任一期未核实完整数值时，差额待核实。",
                "period": periods,
                "unit": metric.unit,
                "resultIndexes": [indexes[0][0], indexes[1][0]],
            }
        )
        if dimension:
            if None not in (left.total, right.total):
                breakdown, complete = _breakdown(
                    left, right, dimension, metric.unit, allow_absent=metric.dataset != "feeding_fee_monthly"
                )
            else:
                breakdown, complete = f"按{DIMS[dimension]}分解的差额也待核实", False
            headline += "，" + breakdown
            if not complete:
                missing.append(breakdown)
            items.append(
                {
                    "label": "按" + DIMS[dimension] + "分解" + metric.title + "差额",
                    "basis": "核对各组在两个期间的数值，仅完整分组可判断差额贡献。",
                    "unit": metric.unit,
                    "period": periods,
                    "resultIndexes": [indexes[0][-1], indexes[1][-1]],
                }
            )
        headlines.append(headline)
    missing.extend(notes)
    length = [(p.end - p.start).days + 1 for p in pair]
    alignment = (
        f"两个期间各核对 {length[0]} 天。"
        if length[0] == length[1]
        else f"比较期 {length[0]} 天，参照期 {length[1]} 天。"
    )
    evidence = {
        "basis": "在同一业务数据快照中核实两期记录，变动按比较期减参照期计算。" + alignment,
        "completeness": "partial" if missing else "complete",
        "items": items,
        "scopeLabels": [*scope_labels, *(span(p) for p in pair)],
        "detailMode": "collapsed",
    }
    if missing:
        evidence["missing"] = list(dict.fromkeys(missing))
    prefix = "、".join(scope_labels[:3])
    headline = (prefix + "，" if prefix else "") + "；".join(headlines) + "。"
    return {"answer": "\n".join([headline, *details, *notes]), "results": results, "evidence": evidence}
