"""Small preview aggregates from the same filtered sheets as the unpaginated report."""

from collections import defaultdict

from .report_daily import date_type, known_sum, rounded_average


def _closing_groups(sheets, *, rooms=False):
    groups = defaultdict(list)
    for sheet in sheets:
        place = sheet.place
        key = (place["facility"], place["roomId"] or place["roomName"]) if rooms else place["species"]
        groups[key].append(sheet)
    result = []
    for group in groups.values():
        place = group[0].place
        name = (place["roomName"] or "房间待核") if rooms else (place["species"] or "种类待核")
        result.append(
            {
                "name": name,
                "facilityName": place["facilityName"] if rooms else "",
                "cages": known_sum(sheet.cages for sheet in group),
                "registered": known_sum(sheet.days[-1].get("animals") for sheet in group),
                "derivedCages": known_sum(sheet.days[-1].get("derivedCages") for sheet in group),
                "missingCages": sum(sheet.cages is None for sheet in group),
            }
        )
    return sorted(result, key=lambda r: (r["cages"] is None, -(r["cages"] or 0), r["name"], r["facilityName"]))


def chart_data(sheets, calendars, *, annual):
    """Use only the current period. Never infer a zero from an empty group or an absent date."""
    closing_month = max(calendars)
    closing = [sheet for sheet in sheets if sheet.month == closing_month]
    island = [sheet for sheet in closing if sheet.place["facility"] == "bioisland"]
    days = {day: [] for dates in calendars.values() for day in dates}
    for sheet in sheets:
        for day, entry in zip(calendars[sheet.month], sheet.days, strict=True):
            days[day].append(entry)

    original = []
    trend = []
    conflicts = 0
    for day, entries in days.items():
        previous = known_sum(e.get("originalCages", e.get("cages")) for e in entries)
        if previous is not None:
            original.append(previous)
        conflicts += sum(bool(e.get("cageConflict")) for e in entries)
        if not annual:
            trend.append(
                {
                    "date": day,
                    "dateType": date_type(day),
                    "cages": known_sum(e.get("cages") for e in entries),
                    "derivedCages": known_sum(e.get("derivedCages") for e in entries),
                    "missingCages": sum(e.get("cages") is None for e in entries),
                }
            )
    original_days = known_sum(original)
    return {
        "days": trend,
        "rooms": _closing_groups(closing, rooms=True),
        "species": _closing_groups(closing),
        "islandSpecies": _closing_groups(island),
        "derivedCages": known_sum(sheet.days[-1].get("derivedCages") for sheet in closing),
        "conflicts": conflicts,
        "before": {
            "cages": known_sum(sheet.days[-1].get("originalCages", sheet.cages) for sheet in closing),
            "cageDays": original_days,
            "recordedAvgCages": rounded_average(original_days, len(original)),
            "recordedMaxCages": max(original, default=None),
        },
    }
