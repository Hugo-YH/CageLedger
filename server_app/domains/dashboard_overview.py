"""Overview dashboard aggregates built from real business data.

The cage-map based dashboard cards were removed because the cage map is not
fully used in production. This module aggregates intake batches, quantity
sheets and settlement candidate snapshots instead.
"""

from __future__ import annotations

import calendar
import json
from collections import Counter, defaultdict
from contextlib import ExitStack
from datetime import date

from server_app.cache import (
    cache_build_lock,
    cache_generation,
    cache_get,
    cache_key,
    cache_set,
    invalidate_data_cache_prefixes,
)
from server_app.domains.billing.candidates import dashboard_candidate_snapshots
from server_app.domains.billing.profiles import billing_profile_for_room
from server_app.domains.iacuc.rules import normalize_iacuc_number
from server_app.domains.intake.strain_standard import standardize_strain
from server_app.repositories.dashboard import intake_statistics_rows
from server_app.runtime_logging import log_stage
from server_app.shared import as_int, clean_text
from server_app.shared.money_fields import money_sum

DASHBOARD_CACHE_TTL_SECONDS = 60
DASHBOARD_HISTORY_CACHE_TTL_SECONDS = 300


def default_overview_month():
    today = date.today()
    year = today.year
    month = today.month - 1
    if month <= 0:
        month += 12
        year -= 1
    return f"{year:04d}-{month:02d}"


def invalidate_dashboard_overview_cache():
    invalidate_data_cache_prefixes("dashboard_overview::")


def _dashboard_stage(stage):
    return log_stage("dashboard_overview", stage, component="dashboard", slow_only=True)


def dashboard_overview_payload(conn, month: str, rooms=None, *, calculate=None, prepare_calculations=None):
    month = clean_text(month)
    database = next((row[2] for row in conn.execute("PRAGMA database_list") if row[1] == "main"), "")
    room_ids = sorted(clean_text(room.get("id", "")) for room in rooms) if rooms is not None else None
    cache_key_value = cache_key("dashboard_overview", database=database, month=month, rooms=room_ids)
    cached = cache_get(cache_key_value, connection=conn) if database else None
    if cached is not None:
        return cached
    with ExitStack() as stack:
        with _dashboard_stage("cache_wait"):
            stack.enter_context(cache_build_lock(cache_key_value, conn))
        return _cached_overview(conn, month, rooms, cache_key_value, database, calculate, prepare_calculations)


def _cached_overview(conn, month, rooms, key, database, calculate, prepare_calculations):
    _cache_generation = cache_generation()
    # Temporary/in-memory databases have no stable shared identity. Never let
    # one connection's overview leak into another through the process cache.
    cached = cache_get(key, connection=conn) if database else None
    if cached is not None:
        return cached

    with _dashboard_stage("room_catalog"):
        rooms = rooms if rooms is not None else _read_rooms(conn)
        room_by_id = {clean_text(room.get("id", "")): room for room in rooms}
        room_by_name = {clean_text(room.get("name", "")): room for room in rooms}
    with _dashboard_stage("intake"):
        intake = _intake_overview(conn, month)
    with _dashboard_stage("rooms"):
        rooms_overview = _rooms_overview(conn, month, room_by_id, room_by_name)
    with _dashboard_stage("billing_candidates"):
        pi_overview = _pi_overview(conn, month, calculate=calculate, prepare_calculations=prepare_calculations)
    with _dashboard_stage("summary"):
        payload = {
            "month": month,
            "availableMonths": _available_months(conn),
            "intake": intake,
            "rooms": rooms_overview,
            "pi": pi_overview,
            "feedingFeeTotal": _feeding_fee_total(pi_overview),
            "quantitySheetIacucCount": _quantity_sheet_iacuc_count(conn, month),
        }
    ttl_seconds = DASHBOARD_HISTORY_CACHE_TTL_SECONDS if month == "all" else DASHBOARD_CACHE_TTL_SECONDS
    return cache_set(
        key,
        payload,
        ttl_seconds=ttl_seconds,
        expected_generation=_cache_generation if database and conn.in_transaction is not True else -1,
    )


def _quantity_sheet_iacuc_count(conn, month):
    where = "" if month == "all" else "WHERE month = ?"
    rows = conn.execute(
        f"SELECT DISTINCT iacuc FROM quantity_sheets {where}", () if month == "all" else (month,)
    ).fetchall()
    return len({iacuc for row in rows if (iacuc := normalize_iacuc_number(row["iacuc"] or ""))})


def _feeding_fee_total(items):
    states = [item.get("amountState", "ready") for item in items]
    if "error" in states:
        return {"amount": None, "amountState": "error"}
    if "pending" in states or any(item.get("amount") is None for item in items):
        return {"amount": None, "amountState": "pending"}
    return {"amount": money_sum(item.get("amount", 0) for item in items), "amountState": "ready"}


def _available_months(conn):
    rows = conn.execute(
        """
        SELECT month
        FROM quantity_sheets
        WHERE TRIM(COALESCE(month, '')) != ''
        UNION
        SELECT substr(intake_date, 1, 7) AS month
        FROM intake_batches
        WHERE TRIM(COALESCE(intake_date, '')) != ''
        ORDER BY month DESC
        """
    ).fetchall()
    return [clean_text(row["month"]) for row in rows if clean_text(row["month"])]


def _read_rooms(conn):
    rows = conn.execute("SELECT payload FROM rooms ORDER BY rowid").fetchall()
    return [json.loads(row["payload"]) for row in rows]


def _intake_overview(conn, month):
    if month == "all":
        batches = intake_statistics_rows(conn)
    else:
        year, month_number = _split_month(month)
        next_year = year + 1 if month_number == 12 else year
        next_month = 1 if month_number == 12 else month_number + 1
        batches = intake_statistics_rows(
            conn, f"{year:04d}-{month_number:02d}-01", f"{next_year:04d}-{next_month:02d}-01"
        )

    by_month = defaultdict(lambda: {"batches": 0, "animals": 0})
    by_day = defaultdict(lambda: {"batches": 0, "animals": 0})
    by_strain = Counter()
    by_species = Counter()
    standardized = {}

    for batch in batches:
        intake_date = clean_text(batch.get("intakeDate", ""))[:10]
        batch_month = intake_date[:7]
        quantity = max(as_int(batch.get("quantity")) or 0, 0)
        by_month[batch_month]["batches"] += 1
        by_month[batch_month]["animals"] += quantity

        if month != "all" and batch_month == month:
            day = 0
            if len(intake_date) == 10 and intake_date[8:10].isdigit():
                day = int(intake_date[8:10])
            if day:
                by_day[day]["batches"] += 1
                by_day[day]["animals"] += quantity

        if month == "all" or batch_month == month:
            strain_label = clean_text(batch.get("strainStandard") or batch.get("strainRaw") or "未识别")
            if strain_label not in standardized:
                standardized[strain_label] = standardize_strain(strain_label) or strain_label
            strain = standardized[strain_label]
            by_strain[strain] += quantity
            species = clean_text(batch.get("species", "") or "未识别")
            by_species[species] += quantity

    if month == "all":
        latest_month = max(by_month) if by_month else default_overview_month()
        year, month_number = _split_month(latest_month)
    else:
        year, month_number = _split_month(month)

    if month == "all":
        current_batches = sum(item["batches"] for item in by_month.values())
        current_animals = sum(item["animals"] for item in by_month.values())
    else:
        current_batches = by_month.get(month, {}).get("batches", 0)
        current_animals = by_month.get(month, {}).get("animals", 0)

    if month == "all":
        trend_unit = "month"
        trend = []
        for offset in range(5, -1, -1):
            year_value = year
            month_value = month_number - offset
            while month_value <= 0:
                month_value += 12
                year_value -= 1
            key = f"{year_value:04d}-{month_value:02d}"
            trend.append(
                {
                    "month": key,
                    "batches": by_month.get(key, {}).get("batches", 0),
                    "animals": by_month.get(key, {}).get("animals", 0),
                }
            )
    else:
        trend_unit = "day"
        total_days = calendar.monthrange(year, month_number)[1]
        trend = [
            {"day": day, "batches": by_day[day]["batches"], "animals": by_day[day]["animals"]}
            for day in range(1, total_days + 1)
        ]

    return {
        "month": month,
        "batches": current_batches,
        "animals": current_animals,
        "trendUnit": trend_unit,
        "trend": trend,
        "strains": [{"strain": strain, "animals": count} for strain, count in by_strain.most_common(10)],
        "species": [{"species": species, "animals": count} for species, count in by_species.most_common(10)],
    }


def _rooms_overview(conn, month, room_by_id, room_by_name):
    if month == "all":
        rows = conn.execute(
            "SELECT month, room_name, payload FROM quantity_sheets "
            "WHERE TRIM(COALESCE(month, '')) != '' ORDER BY month, room_name"
        )
    else:
        rows = conn.execute(
            "SELECT month, room_name, payload FROM quantity_sheets WHERE month = ? ORDER BY room_name",
            (month,),
        )

    # Quantity-sheet rows only record change points. Expand each sheet to every
    # calendar day: the cage count starts from the initial balance and rows
    # update it on their date, keeping the last known value in between. This
    # matches the billing statement calculation so room totals cover the whole
    # month instead of only the recorded dates.
    daily_by_room_month: dict[str, dict[str, list[int]]] = defaultdict(dict)
    calendars = {}
    dates = {}
    for row in rows:
        sheet_month = clean_text(row["month"] or "")
        if not sheet_month:
            continue
        room_name = clean_text(row["room_name"] or "")
        if not room_name:
            continue
        sheet = json.loads(row["payload"])
        if sheet_month not in calendars:
            total_days = calendar.monthrange(*_split_month(sheet_month))[1]
            calendars[sheet_month] = {f"{sheet_month}-{day:02d}": day for day in range(1, total_days + 1)}
        calendar_days = calendars[sheet_month]
        total_days = len(calendar_days)
        by_day = {}
        for detail in sheet.get("rows", []):
            raw_date = detail.get("date", "")
            # Dates are normally strings; preserve original conversion for old JSON values.
            if isinstance(raw_date, str):
                if raw_date not in dates:
                    dates[raw_date] = clean_text(raw_date)[:10]
                date_text = dates[raw_date]
            else:
                date_text = clean_text(raw_date)[:10]
            day = calendar_days.get(date_text)
            if day is not None:
                by_day[day] = detail
        daily = daily_by_room_month[room_name].setdefault(sheet_month, [0] * (total_days + 1))
        current = max(as_int(sheet.get("initialCageCount")) or 0, 0)
        daily[1] += current
        for day_number, detail in sorted(by_day.items()):
            detail_count = detail.get("cageCount")
            next_count = (
                max(as_int(detail_count) or 0, 0)
                if detail_count is not None
                else max(
                    current
                    + max(as_int(detail.get("addedCount")) or 0, 0)
                    - max(as_int(detail.get("removedCount")) or 0, 0),
                    0,
                )
            )
            daily[day_number] += next_count - current
            current = next_count

    # Expand each combined room/month once, rather than once per source sheet.
    for monthly in daily_by_room_month.values():
        for daily in monthly.values():
            for day in range(2, len(daily)):
                daily[day] += daily[day - 1]

    result = []
    for room_name, monthly in sorted(daily_by_room_month.items()):
        room = room_by_name.get(room_name) or {}
        profile = billing_profile_for_room(room)
        unit_price = profile.get("unitPrice") or 0
        if month == "all":
            cage_days = sum(sum(daily) for daily in monthly.values())
            result.append(
                {
                    "roomName": room_name,
                    "species": profile.get("species", ""),
                    "cageDays": cage_days,
                    "amount": round(cage_days * unit_price, 2),
                    "unitPrice": unit_price,
                    "firstDay": 0,
                    "lastDay": 0,
                    "days": len(monthly),
                    "trendUnit": "month",
                    "trend": [
                        {"day": int(sheet_month[5:]), "cages": sum(daily), "label": sheet_month}
                        for sheet_month, daily in sorted(monthly.items())
                    ],
                }
            )
        else:
            daily_list = monthly.get(month, [])
            total_days = calendar.monthrange(*_split_month(month))[1]
            daily_list = (daily_list + [0] * (total_days + 1))[: total_days + 1]
            cage_days = sum(daily_list)
            occupied_days = [day for day, cages in enumerate(daily_list) if cages > 0]
            result.append(
                {
                    "roomName": room_name,
                    "species": profile.get("species", ""),
                    "cageDays": cage_days,
                    "amount": round(cage_days * unit_price, 2),
                    "unitPrice": unit_price,
                    "firstDay": occupied_days[0] if occupied_days else 0,
                    "lastDay": occupied_days[-1] if occupied_days else 0,
                    "days": total_days,
                    "trendUnit": "day",
                    "trend": [
                        {"day": day_number, "cages": daily_list[day_number]} for day_number in range(1, total_days + 1)
                    ],
                }
            )
    return result


def _pi_overview(conn, month, *, calculate=None, prepare_calculations=None):
    rows = dashboard_candidate_snapshots(conn, month, calculate=calculate, prepare_calculations=prepare_calculations)
    if not rows:
        return []

    aggregated: dict[str, dict[str, object]] = {}
    for row in rows:
        pi = clean_text(row["pi"] or "")
        if not pi:
            continue
        item = aggregated.setdefault(pi, {"amounts": [], "iacucs": set(), "amountState": "ready", "amountError": ""})
        if row["is_stale"] or row["total_amount"] is None or row["error_message"]:
            if row["error_message"]:
                item["amountState"] = "error"
                item["amountError"] = clean_text(row["error_message"])
            elif item["amountState"] == "ready":
                item["amountState"] = "pending"
        else:
            item["amounts"].append(row["total_amount"])
        try:
            item["iacucs"].update(json.loads(row["iacucs_json"] or "[]"))
        except (TypeError, ValueError):
            pass
    result = []
    for pi, item in aggregated.items():
        amount = money_sum(item["amounts"])
        entry = {
            "pi": pi,
            "amount": amount,
            "amountState": item["amountState"],
            "iacucCount": len(item["iacucs"]),
        }
        if item["amountState"] == "error" and item["amountError"]:
            entry["amountError"] = item["amountError"]
        result.append(entry)
    return sorted(
        result,
        key=lambda item: (item["amountState"] != "ready", -item["amount"], item["pi"]),
    )


def _split_month(month):
    try:
        year, month_number = [int(part) for part in str(month).split("-", 1)]
        return year, month_number
    except (TypeError, ValueError):
        return 0, 1
