"""Monthly cage balances from the same per-sheet calendar as the quantity PDF."""

import json

from server_app.shared.concurrency import require_exact_version
from server_app.shared.quantity_balances import sheet_calendar

from . import repository
from .arrivals import today
from .ledger import last_date
from .projection import digest
from .report_daily import FACILITIES, known_sum, location

VIEW = "monthlyCages"


def _selection(body, key):
    values = body.get(key, [])
    if not isinstance(values, list) or any(not isinstance(v, str) or not v.strip() for v in values):
        raise ValueError("设施和饲养间筛选应为非空标识组成的数组")
    return sorted({v.strip() for v in values})


def _room(row):
    name = row["current_name"] or row["room_name"] or ""
    identity = row["room_id"] or "unassigned:" + digest(name)
    facility = row["facility"] if row["facility"] in ("zhujiang", "bioisland") else "unknown"
    return {
        "id": identity,
        "name": name or "房间待核对",
        "facility": facility,
        "facilityName": FACILITIES.get(facility, FACILITIES[""]),
    }


def _totals(days, recorded):
    cage_days = known_sum(days)
    return {
        "average": cage_days / recorded if cage_days is not None and recorded else None,
        "closing": days[-1],
        "cageDays": cage_days,
    }


def _contribution(days, recorded, total):
    measures = _totals(days, recorded)
    part = measures["cageDays"]
    return {**measures, "share": part / total if total and part is not None else None}


def _usage_order(row, key):
    return (row["cageDays"] is None, -(row["cageDays"] or 0), row[key])


def snapshot(conn, body, *, export=False):
    period = body.get("period")
    current = today()
    if not isinstance(period, str) or len(period) != 7 or period > current[:7]:
        raise ValueError("请选择不晚于本月的有效月份")
    cutoff = min(last_date(period), current)
    length = int(cutoff[-2:])
    filters = {key: _selection(body, key) for key in ("facilities", "roomIds")}
    facilities, room_ids = set(filters["facilities"]), set(filters["roomIds"])
    rooms = {}
    sources = []
    by_pi = {}
    days = [None] * length
    coverage = [0] * length
    for row in repository.monthly_quantity_sheets(conn, period):
        room = _room(row)
        rooms.setdefault(room["id"], room)
        if (facilities and room["facility"] not in facilities) or (room_ids and room["id"] not in room_ids):
            continue
        sheet = json.loads(row["payload"])
        sources.append(digest([row["id"], room["id"], sheet]))
        place = location(sheet)
        group = by_pi.setdefault(place["pi"], {}).setdefault(place["iacuc"], [None] * length)
        for index, (_, _, cages) in enumerate(sheet_calendar(sheet, length)):
            if cages is not None:
                coverage[index] += 1
                days[index] = (days[index] or 0) + cages
                group[index] = (group[index] or 0) + cages

    options = sorted(rooms.values(), key=lambda r: (r["facility"], r["name"], r["id"]))
    version = digest([VIEW, period, cutoff, filters, options, sources])
    if export:
        require_exact_version(version, body.get("version"), "数量表或筛选范围已变化，请刷新后重新导出")
    count = len(sources)
    recorded = sum(n > 0 for n in coverage)
    totals = _totals(days, recorded)
    principals = []
    for pi, by_iacuc in by_pi.items():
        # All averages use the same recorded days, but each share is relative to its parent.
        values = [known_sum(day) for day in zip(*by_iacuc.values(), strict=True)]
        measures = _contribution(values, recorded, totals["cageDays"])
        protocols = [
            {"iacuc": code, **_contribution(series, recorded, measures["cageDays"])}
            for code, series in by_iacuc.items()
        ]
        protocols.sort(key=lambda row: _usage_order(row, "iacuc"))
        principals.append({"pi": pi, "days": values, **measures, "protocols": protocols})
    principals.sort(key=lambda row: _usage_order(row, "pi"))
    result = {
        "period": period,
        "asOf": cutoff,
        "version": version,
        "options": {"rooms": options},
        "sheetCount": count,
        "recordedDays": recorded,
        "partialDays": sum(0 < n < count for n in coverage),
        **totals,
        "days": days,
        "principals": principals,
    }
    if export:
        result.update(view=VIEW, filters=filters, coverage=coverage)
    return result
