"""Monthly cage balances with read-only supplements to the saved quantity calendar."""

import json

from server_app.repositories.person_names import split_person_names
from server_app.shared.concurrency import require_exact_version

from . import repository
from .arrivals import today
from .ledger import last_date, operating_cage_days, single_housing_sheet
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
        "area": (row["area"] or "").strip(),
    }


def _totals(days, recorded):
    cage_days = known_sum(days)
    return {
        "average": cage_days / recorded if cage_days is not None and recorded else None,
        "closing": days[-1],
        "cageDays": cage_days,
    }


def _share(part, total):
    return part / total if total and part is not None else None


def _contribution(days, recorded, total):
    measures = _totals(days, recorded)
    return {**measures, "share": _share(measures["cageDays"], total)}


def _usage_order(row, key):
    return (row["cageDays"] is None, -(row["cageDays"] or 0), row[key])


def _protocol(code, group, rooms, recorded, total):
    series, owners, room_totals = group
    measures = _contribution(series, recorded, total)
    usage = [
        {**rooms[key], "closing": closing, "cageDays": count, "share": _share(count, measures["cageDays"])}
        for key, (count, closing) in room_totals.items()
    ]
    usage.sort(key=lambda row: _usage_order(row, "id"))
    return {
        "iacuc": code,
        "owner": "、".join(dict.fromkeys(owners)),
        "days": series,
        "rooms": usage,
        **measures,
    }


def inferred_cages(sheet, room):
    """Keep preview annotations separate from the original document and editable rows."""
    period = sheet.get("month")
    current = today()
    if not isinstance(period, str) or period > current[:7] or not single_housing_sheet(sheet, room):
        return {}
    try:
        length = int(min(last_date(period), current)[-2:])
    except ValueError:
        return {}
    return {
        f"{period}-{day:02d}": cages
        for day, (cages, inferred) in enumerate(operating_cage_days(sheet, length, True), 1)
        if inferred
    }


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
        profile = {
            "name": room["name"],
            "defaultSpecies": row["defaultSpecies"],
            "defaultBillingItem": row["defaultBillingItem"],
            "billingProfileConfirmed": row["billingProfileConfirmed"],
        }
        single_housing = single_housing_sheet(sheet, profile)
        sources.append(digest([row["id"], room["id"], sheet, single_housing]))
        place = location(sheet)
        by_iacuc = by_pi.setdefault(place["pi"], {})
        series, owners, room_totals = by_iacuc.setdefault(place["iacuc"], ([None] * length, [], {}))
        owners.extend(split_person_names(sheet.get("owner")))
        room_days, room_closing = room_totals.get(room["id"], (None, None))
        for index, (cages, _) in enumerate(operating_cage_days(sheet, length, single_housing)):
            if cages is not None:
                coverage[index] += 1
                days[index] = (days[index] or 0) + cages
                series[index] = (series[index] or 0) + cages
                room_days = (room_days or 0) + cages
                if index == length - 1:
                    room_closing = (room_closing or 0) + cages
        room_totals[room["id"]] = room_days, room_closing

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
        series_by_protocol = (series for series, _, _ in by_iacuc.values())
        values = [known_sum(day) for day in zip(*series_by_protocol, strict=True)]
        measures = _contribution(values, recorded, totals["cageDays"])
        protocols = [_protocol(code, group, rooms, recorded, measures["cageDays"]) for code, group in by_iacuc.items()]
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
