"""Read-only husbandry reporting from the caller's filtered, versioned source records."""

from collections import defaultdict
from datetime import date, timedelta
from functools import partial

from .deliveries import DeliveryRows
from .interpretation import interpretation, peak_contribution
from .report_arrivals import ArrivalRows, IssueRows, monthly_arrivals, receipt_totals
from .report_daily import (
    FACILITIES,
    DailyRows,
    Sheet,
    calendar_days,
    criteria,
    known_sum,
    location,
    matches,
    operations,
)
from .report_sections import CHANGES, sections
from .visualization import chart_data


def _calendars(period, today):
    as_of = date.fromisoformat(today)
    try:
        first = date.fromisoformat(period + ("-01-01" if len(period) == 4 else "-01"))
        if len(period) not in {4, 7} or not first.isoformat().startswith(period) or first > as_of:
            raise ValueError
    except (ValueError, TypeError) as exc:
        raise ValueError("请选择不晚于今天的有效月份或年份") from exc
    if len(period) == 7:
        months = [period]
        if first > date.min:
            months.append((first - timedelta(days=1)).isoformat()[:7])
    else:
        end = as_of.month if first.year == as_of.year else 12
        months = [f"{period}-{month:02}" for month in range(1, end + 1)]
    return {month: calendar_days(month, today) for month in months}


def _difference(confirmed, theoretical):
    if confirmed is not None and theoretical is not None:
        return confirmed - theoretical
    return None


def _project(sheet):
    row = sheet.row
    result = {
        **sheet.place,
        "period": sheet.month,
        "sheetId": row["id"],
        **{key: row.get(key) for key in ("opening", *CHANGES, "theoretical")},
        "cageDays": known_sum(day.get("cages") for day in sheet.days),
        "animalDays": known_sum(day.get("animals") for day in sheet.days),
        "animals": sheet.animals,
        "cages": sheet.cages,
        "originalCages": sheet.days[-1].get("originalCages"),
        "derivedCages": sheet.days[-1].get("derivedCages"),
        "registered": sheet.days[-1].get("animals"),
        "confirmed": "已确认" if row.get("confirmed") else "未确认",
        "difference": _difference(sheet.animals, row.get("theoretical")),
    }
    issues = sheet.issues.copy()
    if result["opening"] is None:
        issues.append("期初只数待核")
    if any(result[key] is None for key in CHANGES):
        issues.append("只数变动记录不完整")
    if result["difference"]:
        issues.append("确认结余与理论结余存在差异")
    result["status"] = "；".join(dict.fromkeys(issues))
    return result


def _volumes(sheets, months):
    # Annual movements accumulate. Stock is a point-in-time measure at the two boundaries.
    totals = {key: known_sum(sheet.row.get(key) for sheet in sheets) for key in CHANGES}
    first = [sheet for sheet in sheets if sheet.month == min(months)]
    totals["opening"] = known_sum(sheet.row.get("opening") for sheet in first)
    if len(months) == 1:
        totals["theoretical"] = known_sum(sheet.row.get("theoretical") for sheet in sheets)
    elif (
        first
        and {sheet.month for sheet in sheets} == set(months)
        and all(s.row.get("opening") is not None for s in first)
        and all(s.row.get(key) is not None for s in sheets for key in CHANGES)
    ):
        totals["theoretical"] = (
            totals["opening"]
            + totals["purchased"]
            + totals["split"]
            + totals["transferIn"]
            - totals["transferOut"]
            - totals["sampled"]
            - totals["deaths"]
        )
    else:
        totals["theoretical"] = None
    return totals


def _status(result, sheets, records, months, current):
    notes = []
    if not sheets:
        notes.append("无数量表")
    elif result["missingDays"]:
        notes.append("笼数有缺报，登记日均与登记最高值按已知小计计算")
    if any(
        s.place["facility"] == "bioisland"
        and s.place["species"] == "豚鼠"
        and s.month == max(months)
        and s.cages is None
        for s in sheets
    ):
        notes.append("生物岛豚鼠期末笼数待补")
    if current:
        notes.append("本月尚未结束" if len(months) == 1 else "本年截至今日")
    if result["missingAnimals"]:
        notes.append("期末只数仅计已确认")
    elif sheets and result["missingAnimals"] is None:
        notes.append("期末缺报")
    if sheets and any(sheet.row.get(key) is None for sheet in sheets for key in ("opening", *CHANGES)):
        notes.append("期初或变动只数不完整")
    if any(sheet.issues for sheet in sheets):
        notes.append("数量表待核")
    if result["arrivalIssues"]:
        notes.append("期末接收待核")
    if any(s.place["facility"] == "bioisland" and s.place["species"] == "兔" for s in sheets) or any(
        r.facility == "bioisland" and r.species == "兔" for r in records
    ):
        notes.append("生物岛兔隔离期初未盘点，仅列已知小计")
    return "；".join(notes)


def _summary(period, months, today, measures, scope, sheets, records, *, species=False):
    # Facility, room and species may select exactly the same sheet instances.
    # This memo belongs to one calendar period within a single report.
    group = tuple(sheets)
    if group not in measures:
        measures[group] = operations(sheets, months)
    result = {
        "period": period,
        **scope,
        **measures[group],
        **receipt_totals(records, max(months)),
    }
    if species or "roomId" not in scope:
        result.update(_volumes(sheets, months))
        result["difference"] = (
            _difference(result["animals"], result["theoretical"]) if not result["missingAnimals"] else None
        )
    result["status"] = _status(
        result,
        sheets,
        records,
        months,
        today[:7] in months and (len(period) == 4 or len(months[today[:7]]) < _end(today)),
    )
    return result


def _end(day):
    from calendar import monthrange

    return monthrange(int(day[:4]), int(day[5:7]))[1]


def _facility(code):
    return {"facility": code, "facilityName": FACILITIES.get(code, code)}


def _breakdowns(summarize, sheets, arrivals, peak):
    rooms, species, intake = defaultdict(list), defaultdict(list), defaultdict(list)
    for sheet in sheets:
        p = sheet.place
        rooms[(p["facility"], p["roomId"] or p["roomName"])].append(sheet)
        species[(p["facility"], p["species"])].append(sheet)
    for record in arrivals:
        intake[(record.facility, record.species)].append(record)
    room_rows = []
    for key in sorted(rooms):
        group = rooms[key]
        scope = {
            **_facility(key[0]),
            "roomId": group[-1].place["roomId"],
            "roomName": group[-1].place["roomName"],
            "species": "、".join(sorted({s.place["species"] for s in group if s.place["species"]})),
        }
        room = summarize(scope, group, [])
        room.update(peak_contribution(group, peak))
        room_rows.append(room)
    species_rows = []
    for key in sorted(species.keys() | intake.keys()):
        scope = {**_facility(key[0]), "species": key[1] or "种类待核对"}
        species_rows.append(summarize(scope, species[key], intake[key], species=True))
    return room_rows, species_rows


def _support(sheets, projects, period):
    """Roll up existing per-sheet totals once, including rooms empty at the cut-off."""
    by_pi = defaultdict(list)
    for sheet, project in zip(sheets, projects, strict=True):
        by_pi[sheet.place["pi"]].append((sheet, project))
    total_cages = known_sum(item["cageDays"] for item in projects)
    total_animals = known_sum(item["animalDays"] for item in projects)
    rows = []
    for pi, group in by_pi.items():
        active = [sheet.place for sheet, _ in group if sheet.active]
        cages = known_sum(item["cageDays"] for _, item in group)
        animals = known_sum(item["animalDays"] for _, item in group)
        rows.append(
            {
                "period": period,
                "pi": pi,
                "sheetCount": len(group),
                "iacucCount": len({p["iacuc"] for p in active if p["iacuc"]}),
                "roomCount": len({p["roomId"] for p in active if p["roomId"]}),
                "speciesCount": len({p["species"] for p in active if p["species"]}),
                "cageDays": cages,
                "cageShare": cages / total_cages if total_cages and cages is not None else None,
                "animalDays": animals,
                "animalShare": animals / total_animals if total_animals and animals is not None else None,
            }
        )
    return sorted(rows, key=lambda row: (row["cageDays"] is None, -(row["cageDays"] or 0), row["pi"]))


def _details(sheets):
    projects, issues = [], []
    for sheet in sheets:
        item = _project(sheet)
        projects.append(item)
        if item["status"]:
            issues.append(
                {
                    **sheet.place,
                    "period": sheet.month,
                    "sheetId": sheet.row["id"],
                    "source": "数量统计表",
                    "issue": item["status"],
                }
            )
    return projects, issues


def build_report(period, rows, arrivals, today, filters, *, include_charts=False):
    """Each input may be a one-pass iterator. Only the overview includes the comparison month."""
    calendars = _calendars(period, today)
    selected = {month: days for month, days in calendars.items() if month.startswith(period)}
    selection = criteria(filters)
    by_month = defaultdict(list)
    facilities = set()
    for row in rows:
        month = row["month"]
        if month not in calendars:
            continue
        place = location(row)
        if matches(place, selection):
            by_month[month].append(Sheet(row, place, calendars[month]))
            facilities.add(place["facility"])
    for group in by_month.values():
        group.sort(
            key=lambda s: (s.place["facility"], s.place["roomName"], s.place["roomId"], s.place["iacuc"], s.row["id"])
        )
    intake, undated, totals, deliveries = monthly_arrivals(arrivals, selection, calendars, period)
    facilities.update(facility for groups in totals.values() for facility, _ in groups)
    scopes = [filters["facility"]] if filters.get("facility") else ["all", *sorted(facilities)]
    active_sheets = [s for month in selected for s in by_month[month]]
    overview, rooms, species = [], [], []
    periods = [(m, by_month[m], {m: days}) for m, days in calendars.items()]
    if len(period) == 4:
        periods.append((period, active_sheets, selected))
    for key, sheets, days in periods:
        records = [group for month in days for group in totals[month].values()]
        summarize = partial(_summary, key, days, today, {})
        scope_start = len(overview)
        for facility in scopes:
            records_here = records if facility == "all" else [r for r in records if r.facility == facility]
            sheets_here = sheets if facility == "all" else [s for s in sheets if s.place["facility"] == facility]
            overview.append(summarize(_facility(facility), sheets_here, records_here))
        if key.startswith(period):
            # The first scope is the selected facility, or the combined total.
            per_room, per_species = _breakdowns(summarize, sheets, records, overview[scope_start]["recordedMaxDate"])
            rooms.extend(per_room)
            species.extend(per_species)
    closing = [r for r in intake[max(selected)] if r.source["receiptDate"]]
    projects, issues = _details(active_sheets)
    blocks = DailyRows.group_months(by_month, selected)
    support = _support(active_sheets, projects, period)
    return {
        "period": period,
        "filters": filters,
        "insights": interpretation(period, scopes[0], overview, rooms),
        "asOf": selected[max(selected)][-1],
        "undatedReceipts": len(undated),
        **({"charts": chart_data(active_sheets, selected, projects, support, rooms, period)} if include_charts else {}),
        "sections": sections(
            overview,
            rooms,
            species,
            DailyRows(blocks, weekly=True),
            DailyRows(blocks),
            projects,
            ArrivalRows((month, intake[month]) for month in selected),
            IssueRows(issues, closing, undated, max(selected)),
            DeliveryRows(deliveries),
            support,
        ),
    }
