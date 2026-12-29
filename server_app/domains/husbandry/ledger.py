"""Operate on saved movements in their recorded unit. Missing balances stay unknown."""

import calendar
from collections import defaultdict
from functools import lru_cache

from server_app.domains.billing.profiles import BILLING_RULES
from server_app.domains.intake.animal_species import animal_label, canonical_species
from server_app.domains.reception.dates import valid_date
from server_app.shared.quantity_balances import movement_field, row_count, sheet_calendar

from .arrivals import digest, norm

INCOMING = {"购入": "purchased", "分笼": "split", "转入": "transferIn"}
OUTGOING = {"转出": "transferOut", "取材": "sampled", "死亡": "deaths"}
SINGLE_HOUSING_SPECIES = ("兔", "猴", "犬")


def last_date(month):
    if not valid_date(month + "-01"):
        raise ValueError("请提供有效月份")
    year, m = map(int, month.split("-"))
    return f"{month}-{calendar.monthrange(year, m)[1]}"


@lru_cache(maxsize=48)
def _days(end):
    # Only validated calendar dates are shared, never sheet or room values.
    return tuple(f"{end[:7]}-{n:02d}" for n in range(1, int(end[-2:]) + 1))


def _species(room, *, strict=False):
    configured = canonical_species(room.get("defaultSpecies"))
    item = BILLING_RULES.get(room.get("defaultBillingItem"), {}).get("species")
    if strict and room.get("defaultSpecies") and not configured:
        return ""
    if configured and item and configured != item:
        return ""
    return animal_label(configured or item) or ""


def single_housing_room(room) -> bool:
    return room.get("facility") == "bioisland" and _species(room, strict=True) in SINGLE_HOUSING_SPECIES


def single_housing_sheet(sheet, room):
    """Use the species saved on older sheets, or the room profile for current sheets."""
    if movement_field(sheet) != "animalCount":
        return False
    if sheet.get("species"):
        species = animal_label(canonical_species(sheet["species"]))
    elif (
        not room.get("billingProfileConfirmed")
        and room.get("defaultSpecies") in (None, "", "mouse")
        and room.get("defaultBillingItem") in (None, "", "mouse_standard")
    ):
        # Legacy rooms can still have the unconfirmed mouse defaults from the new-room form.
        species = animal_label(canonical_species(sheet.get("roomName") or room.get("name")))
    else:
        species = _species(room, strict=True)
    return species in SINGLE_HOUSING_SPECIES


def _single_housing_step(animals, cages, row):
    """Track only defensible balances. A mirror may come from a different counting unit."""
    entered = row_count(row.get("cageCount"))
    if row.get("transferSourceSheetId") or row.get("transferMirrorContrib"):
        return None, entered
    if row.get("animalCount") not in (None, ""):
        animals = row_count(row["animalCount"])
    else:
        added = row_count(row.get("addedCount") or 0)
        removed = row_count(row.get("removedCount") or 0)
        if added is None or removed is None:
            return None, entered
        if not (added or removed):
            return animals, entered if entered is not None else cages
        animals = row_count(animals + added - removed) if animals is not None else None
    return animals, entered if row.get("cageCount") not in (None, "") else animals


def fill_single_housing_cages(sheet, room):
    """Complete only the normalized draft, in its saved date and row order."""
    if not single_housing_room(room) or movement_field(sheet) != "animalCount":
        return
    # Opening zero is a form default. A dated animal balance of zero is explicit.
    animals = row_count(sheet.get("initialAnimalCount")) or None
    for row in sheet["rows"]:
        animals, cages = _single_housing_step(animals, None, row)
        if cages is not None and row.get("cageCount") is None:
            row["cageCount"] = cages


def operating_cage_days(sheet, length, single_housing):
    """Yield cage counts, the supplement marker and source rows from the same read-only calendar."""
    animals = row_count(sheet.get("initialAnimalCount")) or None
    cages = row_count(sheet.get("initialCageCount")) or animals
    for rows, _, recorded in sheet_calendar(sheet, length):
        if not single_housing:
            yield recorded, False, rows
            continue
        for row in rows:
            animals, cages = _single_housing_step(animals, cages, row)
        if cages is None:
            yield recorded, False, rows
        else:
            yield cages, cages != recorded, rows


def _balance(old, raw, delta, issues):
    next_value = old + delta if old is not None else None
    if next_value is not None and next_value < 0:
        issues.add("增减后出现负数")
        next_value = None
    if raw not in ("", None):
        current = row_count(raw)
        if current is None:
            issues.add("结余无效")
        return current
    return next_value


def sheet_header(sheet, room, *, for_report=True):
    month = sheet["month"]
    facility = room.get("facility", "")
    species = _species(room, strict=for_report and facility == "bioisland")
    return {
        "id": sheet.get("id", ""),
        "month": month,
        "roomId": sheet.get("roomId", ""),
        "roomName": room.get("name") or sheet.get("roomName", ""),
        "facility": facility,
        "species": species,
        "iacuc": norm(sheet.get("iacuc", "")),
        "pi": sheet.get("pi", ""),
    }


def ledger(sheet, room, as_of, header=None):
    """Project daily housing occupancy without changing the source or the close confirmation."""
    return _ledger(sheet, header or sheet_header(sheet, room), as_of, for_report=True)


def _ledger(sheet, header, as_of, *, for_report):
    month = sheet["month"]
    end = last_date(month)
    field = movement_field(sheet)
    detailed = field == "animalCount"
    facility, species = header["facility"], header["species"]
    island_report = for_report and facility == "bioisland"
    single_housing = island_report and species not in ("", "豚鼠")
    totals = {key: (0 if detailed else None) for key in (*INCOMING.values(), *OUTGOING.values())}
    issues = set()
    by_date = defaultdict(list)
    for r in sheet.get("rows", []):
        day = valid_date(r.get("date"))
        if not day or day[:7] != month:
            issues.add("明细日期异常")
        elif day <= as_of:
            by_date[day].append(r)
    # Old clients store zero as the form default. A recorded row, including 0, is explicit.
    opening = animals = (row_count(sheet.get("initialAnimalCount")) or None) if detailed else None
    cages = row_count(sheet.get("initialCageCount")) or None
    days = []
    delta = 0
    activity = False
    for n, day in enumerate(_days(end), 1):
        if day > as_of:
            break
        added = removed = 0
        conflict = False
        for r in by_date.get(day, ()):
            incoming, outgoing = 0, 0
            for side, mapping in (("added", INCOMING), ("removed", OUTGOING)):
                raw = r.get(side + "Count")
                if raw in ("", None):
                    continue
                count = row_count(raw)
                if count is None:
                    issues.add("增减数量无效")
                    continue
                if not count:
                    continue
                if side == "added":
                    incoming = count
                else:
                    outgoing = count
                if detailed:
                    category = mapping.get(r.get(side + "Type"))
                    if category:
                        totals[category] += count
                    else:
                        issues.add("增减类型待核")
            added += incoming
            removed += outgoing
            change = incoming - outgoing
            activity |= bool(incoming or outgoing)
            if detailed:
                delta += change
                animals = _balance(animals, r.get("animalCount"), change, issues)
                if n == 1 and not activity and opening is None:
                    opening = animals
            cages = _balance(cages, r.get("cageCount"), 0 if detailed else change, issues)
            # Compare a newly recorded cage count to the balance at that entry, never a
            # carried balance to a later movement (including another entry on the same day).
            if (
                single_housing
                and animals is not None
                and row_count(r.get("cageCount")) is not None
                and cages != animals
            ):
                conflict = True
            if r.get("purchase") and not r["purchase"].get("verified"):
                issues.add("购入来源为预约量，实收待核")
        derived = animals if single_housing else None
        days.append(
            {
                "date": day,
                "animals": animals,
                "cages": derived if derived is not None else cages,
                "originalCages": cages,
                "derivedCages": derived,
                "cageConflict": conflict,
                "added": added if detailed else None,
                "removed": removed if detailed else None,
            }
        )
    theoretical = opening + delta if opening is not None else None
    if not detailed:
        issues.add("仅登记笼数")
    elif opening is None:
        issues.add("缺期初只数")
    elif theoretical != animals:
        issues.add("理论与登记结余不一致")
    if animals is None:
        issues.add("缺结余只数")
    closing_cages = days[-1]["cages"] if days else cages
    if closing_cages is None:
        issues.add("缺结余笼数")
    if any(d["cages"] is None for d in days):
        issues.add("豚鼠笼数待补录" if island_report and species == "豚鼠" else "部分日期缺笼数")
    conflicts = [d["date"][5:] for d in days if d["cageConflict"]]
    if conflicts:
        issues.add(f"{'、'.join(conflicts)} 登记笼数与只数不符，已按一只一笼折算，请核对")
    if not facility:
        issues.add("房间或设施待核")
    if not species:
        issues.add("动物种类待核")
    close = sheet.get("husbandry", {})
    return {
        **header,
        **totals,
        "animals": animals,
        "cages": closing_cages,
        "opening": opening,
        "theoretical": theoretical,
        "confirmed": close.get("status") == "confirmed" and close.get("at") == sheet.get("updatedAt"),
        "issues": sorted(issues),
        "days": days,
    }


def review(sheet, room, as_of):
    result = _ledger(sheet, sheet_header(sheet, room, for_report=False), as_of, for_report=False)
    del result["days"]
    end = last_date(sheet["month"])
    result["monthEnd"] = end <= as_of
    result["canConfirm"] = end <= as_of and result["animals"] is not None and "增减后出现负数" not in result["issues"]
    result["token"] = digest([result, sheet["rows"]])
    return result
