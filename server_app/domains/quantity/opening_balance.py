"""Suggest editable day-one quantities from the preceding saved sheet."""

from datetime import date, timedelta

from server_app.domains.iacuc.rules import normalize_iacuc_number
from server_app.repositories.quantity_sheets import find_quantity_sheet_opening_source
from server_app.shared import clean_text


def _count(value):
    if type(value) is int or (type(value) is float and value.is_integer()):
        return int(value) if value >= 0 else None
    if isinstance(value, str) and value.isascii() and value.isdecimal() and len(value) <= 15:
        return int(value)
    return None


def _closing_balance(sheet, previous_month):
    rows = sheet.get("rows")
    if not isinstance(rows, list):
        return None
    events = []
    for row in rows:
        if not isinstance(row, dict):
            return None
        if all(row.get(field) in (None, "") for field in ("animalCount", "cageCount")) and all(
            row.get(field) in (None, "", 0, "0") for field in ("addedCount", "removedCount")
        ):
            continue
        try:
            day = date.fromisoformat(row.get("date"))
        except (TypeError, ValueError):
            return None
        if day.isoformat() != row["date"] or day.isoformat()[:7] != previous_month:
            return None
        events.append((day, row))

    # The editor and older writers save zero defaults in these fields. An explicit zero in a row is a recorded value.
    animals = _count(sheet.get("initialAnimalCount")) or None
    cages = _count(sheet.get("initialCageCount")) or None
    tracks_animals = sheet.get("billingUnit") == "animal_day" or sheet.get("animalDetailEnabled") is True
    through = f"{previous_month}-01"
    for day, row in sorted(events, key=lambda event: (event[0], clean_text(event[1].get("id", "")))):
        through = day.isoformat()
        raw_added, raw_removed = row.get("addedCount"), row.get("removedCount")
        added = 0 if raw_added in (None, "") else _count(raw_added)
        removed = 0 if raw_removed in (None, "") else _count(raw_removed)
        movement = added != 0 or removed != 0
        if row.get("animalCount") not in (None, ""):
            animals = _count(row["animalCount"])
        elif movement:
            animals = (
                max(animals + added - removed, 0)
                if tracks_animals and animals is not None and added is not None and removed is not None
                else None
            )
        if row.get("cageCount") not in (None, ""):
            cages = _count(row["cageCount"])
        elif movement:
            cages = None
    if animals is None and cages is None:
        return None
    return {"date": through, "animalCount": animals, "cageCount": cages}


def previous_month_opening_balance(conn, month, iacuc, room_id):
    iacuc = normalize_iacuc_number(iacuc).upper()
    if not iacuc or not room_id:
        raise ValueError("请提供 IACUC 编号和房间")
    try:
        start = date.fromisoformat(f"{month}-01")
        if start.isoformat()[:7] != month:
            raise ValueError
        previous_month = (start - timedelta(days=1)).isoformat()[:7]
    except (OverflowError, ValueError) as exc:
        raise ValueError("月份格式应为有效的 YYYY-MM") from exc
    source = find_quantity_sheet_opening_source(conn, month, previous_month, iacuc, room_id)
    return _closing_balance(source, previous_month) if isinstance(source, dict) else None
