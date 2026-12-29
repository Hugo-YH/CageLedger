"""Suggest editable day-one quantities from the preceding saved sheet."""

from datetime import date, timedelta

from server_app.domains.iacuc.rules import normalize_iacuc_number
from server_app.repositories.quantity_sheets import find_quantity_sheet_opening_source
from server_app.shared import clean_text
from server_app.shared.quantity_balances import apply_quantity_row, movement_field, row_count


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
    animals = row_count(sheet.get("initialAnimalCount")) or None
    cages = row_count(sheet.get("initialCageCount")) or None
    field = movement_field(sheet)
    through = f"{previous_month}-01"
    for day, row in sorted(events, key=lambda event: (event[0], clean_text(event[1].get("id", "")))):
        through = day.isoformat()
        raw_added, raw_removed = row.get("addedCount"), row.get("removedCount")
        added = 0 if raw_added in (None, "") else row_count(raw_added)
        removed = 0 if raw_removed in (None, "") else row_count(raw_removed)
        movement = added != 0 or removed != 0
        animals, cages = apply_quantity_row(animals, cages, row, field, added=added or 0, removed=removed or 0)
        # A new form may only be prefilled in the recorded unit, with a known opening balance.
        unverified_movement = added is None or removed is None
        if row.get("animalCount") not in (None, ""):
            animals = row_count(row["animalCount"])
        elif movement and (field != "animalCount" or unverified_movement):
            animals = None
        if row.get("cageCount") not in (None, ""):
            cages = row_count(row["cageCount"])
        elif movement and (field != "cageCount" or unverified_movement):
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


def retain_opening_animal_reference(conn, sheet, previous):
    """Keep a cage-only sheet's suggestion outside the balances used for billing and the next month."""
    if movement_field(sheet) != "cageCount" or not sheet["roomId"] or not sheet["rows"]:
        return
    first = sheet["rows"][0]
    if first["date"] != sheet["month"] + "-01" or first["animalCount"] is not None or sheet["initialAnimalCount"]:
        return
    if previous is None:
        opening = previous_month_opening_balance(conn, sheet["month"], sheet["iacuc"], sheet["roomId"])
    else:
        # An edit must not re-read a changed source or apply the old value to another scope.
        if (
            previous["month"] != sheet["month"]
            or previous.get("roomId") != sheet["roomId"]
            or normalize_iacuc_number(previous["iacuc"]).upper() != normalize_iacuc_number(sheet["iacuc"]).upper()
        ):
            return
        opening = previous.get("openingAnimalReference")
    if opening and opening.get("animalCount") is not None:
        sheet["openingAnimalReference"] = {"date": opening["date"], "animalCount": opening["animalCount"]}
