"""Read comparable daily fee amounts under the same PI allocation as settlement."""

from calendar import monthrange
from datetime import timedelta

from .fee_summary import _evidence_row
from .feeding_fee import SOURCE_ERRORS, _fee_sources, _keys, _months, _principal_filters, fee_owner_projects
from .model import QueryError


def fee_period(conn, check, period, field, filters, context, *, whole_months=None):
    months = _months(
        [
            {"field": "month", "op": "gte", "value": period.start.isoformat()[:7]},
            {"field": "month", "op": "lte", "value": period.end.isoformat()[:7]},
        ]
    )
    if any(f["field"] != "pi" or f["op"] not in {"eq", "in", "person"} for f in filters):
        raise QueryError(
            "当前饲养费逐日核算无法保留上轮的来源、状态、金额或模糊匹配等条件。请确认要比较的项目负责人或伦理编号。"
        )
    names, people = _principal_filters(filters)
    project = context.get("iacuc")
    owner = context.get("personRole") == "owner"
    if owner and (not project or any(person != context.get("owner") for person in people)):
        raise QueryError("按实验负责人比较饲养费需指定关联 IACUC。")
    if owner:
        group = next(iter(names)) if names and len(names) == 1 else None
        matched, _, _ = fee_owner_projects(conn, months, context["owner"], group, project, check)
        if not matched:
            raise QueryError("该期间没有可核对的实验负责人与所选 IACUC 关联记录，请确认项目范围。")
    keys = _keys(conn, months, names, [] if owner else people, check, project=project if owner else None)
    groups = {}
    sources = set()
    missing, known, verified_rows = 0, 0, 0
    by_pi = {}
    monthly = []
    for key, evidence in _fee_sources(conn, keys, check):
        month, pi = key
        sources.add(evidence.source)
        year, m = map(int, month.split("-"))
        last_day = monthrange(year, m)[1]
        end = period.end if month == period.end.isoformat()[:7] and period.end.day != last_day else None
        start = (
            period.start - timedelta(days=1) if month == period.start.isoformat()[:7] and period.start.day > 1 else None
        )
        try:
            right = _evidence_row(key, evidence, end, project, context.get("species"))
            if right["status"] == "no_record":
                continue
            upper = right[field]
            lower = _evidence_row(key, evidence, start, project, context.get("species"))[field] if start else 0
            amount = upper - lower if upper is not None and lower is not None else None
            if amount is None and evidence.source == "frozen" and (end or start):
                whole = _evidence_row(key, evidence, None, project, context.get("species"))[field]
                if whole is not None:
                    monthly.append((month, whole))
        except SOURCE_ERRORS:
            amount = None
        by_pi.setdefault(pi, set()).add(month)
        g = groups.setdefault(pi, [0, 0, 0])
        g[2] += 1
        if amount is None:
            missing += 1
            g[1] += 1
        else:
            verified_rows += 1
            known += amount
            g[0] += amount
    # A month without a source for an included PI cannot supply a verified zero.
    absent_months = set()
    for pi in (names or set()) | groups.keys():
        absent = set(months) - by_pi.get(pi, set())
        if absent:
            absent_months.update(absent)
            groups.setdefault(pi, [0, 0, 0])[1] += len(absent)
            missing += len(absent)
    # Amounts in the underlying fee service are integer cents.
    groups = {pi: (v / 100 if not miss else None, miss, n) for pi, (v, miss, n) in groups.items()}
    value = known / 100 if groups and not missing else None

    notes = []
    if monthly:
        month_sums = {}
        for month, cents in monthly:
            month_sums[month] = month_sums.get(month, 0) + cents
        if whole_months is not None:
            whole_months.update({month: cents / 100 for month, cents in month_sums.items()})
        whole_amounts = (f"{month} 各已核实整月分项合计 {cents / 100:,.2f} 元" for month, cents in month_sums.items())
        notes.append("冻结账单仅能核实整月金额（" + "、".join(whole_amounts) + "），无法用于本期同期差额。")
    if absent_months:
        notes.append("部分负责人组合在 " + "、".join(sorted(absent_months)) + " 缺少对应月份的费用记录。")
    source = (
        "、".join({"frozen": "冻结账单", "live": "数量统计表逐日核算"}.get(s, s) for s in sorted(sources) if s)
        or "月度饲养费"
    )
    summary = value, missing, sum(n for _, _, n in groups.values()), (known / 100 if verified_rows else None)
    return summary, groups, "".join(notes), source
