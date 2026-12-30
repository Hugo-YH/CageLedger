"""Project saved quantity rows in their recorded units and reconcile linked transfers."""

from collections import defaultdict
from dataclasses import dataclass

from server_app.shared import clean_text


def movement_field(sheet, fallback_unit=None):
    unit = sheet.get("billingUnit") or fallback_unit
    return "animalCount" if unit == "animal_day" or sheet.get("animalDetailEnabled") is True else "cageCount"


def row_count(value):
    if value is None:
        return None
    if type(value) is int:
        return value if value >= 0 else None
    if type(value) is float and value.is_integer():
        return int(value) if value >= 0 else None
    if isinstance(value, str) and value.isascii() and value.isdecimal() and len(value) <= 15:
        return int(value)
    return None


def apply_quantity_row(animals, cages, row, field, *, added=None, removed=None):
    """Recorded balances override movements. Movements are measured in only one unit."""
    added = (row_count(row.get("addedCount")) or 0) if added is None else added
    removed = (row_count(row.get("removedCount")) or 0) if removed is None else removed
    recorded_animals = row_count(row.get("animalCount"))
    recorded_cages = row_count(row.get("cageCount"))
    return _apply_counts(animals, cages, field, added, removed, recorded_animals, recorded_cages)


def _apply_counts(animals, cages, field, added, removed, recorded_animals, recorded_cages):
    if recorded_animals is not None:
        animals = recorded_animals
    elif animals is not None and field == "animalCount":
        animals = max(animals + added - removed, 0)
    if recorded_cages is not None:
        cages = recorded_cages
    elif cages is not None and field == "cageCount":
        cages = max(cages + added - removed, 0)
    return animals, cages


def sheet_calendar(sheet, day_count, *, rows_by_day=None):
    """Yield each saved day's rows and printable balances, without inferring transfers or converting units."""
    if rows_by_day is None:
        month = str(sheet.get("month") or "")
        dates = {f"{month}-{day:02d}": [] for day in range(1, day_count + 1)}
        for row in sheet.get("rows") or []:
            day = row.get("date")
            if isinstance(day, str) and (bucket := dates.get(day)) is not None:
                bucket.append(row)
        rows_by_day = dates.values()

    field = movement_field(sheet)
    show_animals = field == "animalCount"
    animals = row_count(sheet.get("initialAnimalCount")) or 0
    cages = row_count(sheet.get("initialCageCount")) or 0
    # Initial zeros are form defaults. A dated balance of zero is an observation.
    cages_entered = cages > 0
    started = animals > 0 or cages > 0
    for index, day_rows in enumerate(rows_by_day):
        if index >= day_count:
            break
        if not isinstance(day_rows, list):
            day_rows = [day_rows] if day_rows else []
        for row in day_rows:
            added = row_count(row.get("addedCount")) or 0
            removed = row_count(row.get("removedCount")) or 0
            recorded_animals = row_count(row.get("animalCount"))
            recorded_cages = row_count(row.get("cageCount"))
            animals, cages = _apply_counts(animals, cages, field, added, removed, recorded_animals, recorded_cages)
            cages_entered = cages_entered or recorded_cages is not None
            started = started or bool(added or removed or recorded_animals is not None or recorded_cages is not None)
        yield (
            day_rows,
            animals if show_animals and started else None,
            cages if started and (not show_animals or cages_entered) else None,
        )


@dataclass
class _Transfer:
    counterpart: str
    field: str
    count: int
    direction: str
    matched: int = 0


_OUT = "out_to_in"
_IN = "in_to_out"


def _row_movements(row):
    return {
        "addedCount": row_count(row.get("addedCount")) or 0,
        "removedCount": row_count(row.get("removedCount")) or 0,
    }


def _contributions(row, movements):
    """A merged row records exact mirror amounts alongside its own movements."""
    contributions = row.get("transferMirrorContrib")
    available = movements.copy()
    if isinstance(contributions, dict):
        for key, value in contributions.items():
            direction = key.rpartition(":")[2]
            if direction not in (_OUT, _IN):
                continue
            field = "addedCount" if direction == _OUT else "removedCount"
            amount = min(row_count(value) or 0, available[field])
            if amount:
                available[field] -= amount
                yield key, field, amount


def independent_transfer_movements(row):
    movements = _row_movements(row)
    # The mirror writer replaces the counterpart for its direction. Keep any original
    # amount in the local balance, but do not infer who that original amount moved to.
    for _, field, _ in tuple(_contributions(row, movements)):
        movements[field] = 0
    return movements


def _source_transfers(rows, states, normalize_iacuc):
    legs = []
    by_contribution = {}
    by_mirror_id = {}
    by_relationship = defaultdict(list)
    for state_id, row in rows:
        if row.get("transferSourceSheetId"):
            continue
        state = states[state_id]
        movements = independent_transfer_movements(row)
        for count_key, peer_key, direction in (
            ("removedCount", "transferOutToIacuc", _OUT),
            ("addedCount", "transferInFromIacuc", _IN),
        ):
            recorded_peer = normalize_iacuc(row.get(peer_key, ""))
            peer = recorded_peer.upper()
            amount = movements[count_key]
            if not amount or not peer or peer == state["iacuc"]:
                continue
            leg = _Transfer(peer, state["field"], amount, direction)
            legs.append(leg)
            row_id = clean_text(row.get("id", ""))
            by_contribution[f"{state_id}:{row_id}:{recorded_peer}:{direction}"] = leg
            by_mirror_id[(state_id, f"xfer-{state_id}-{row_id}-{recorded_peer}-{direction}")] = leg
            by_relationship[(state_id, peer, direction)].append(leg)
    return legs, by_contribution, by_mirror_id, by_relationship


def _mirror_movements(state, row, movements, by_contribution, by_mirror_id, by_relationship, states):
    source = clean_text(row.get("transferSourceSheetId", ""))
    if source:
        leg = by_mirror_id.get((source, clean_text(row.get("id", ""))))
        for key, direction in (("addedCount", _OUT), ("removedCount", _IN)):
            amount = movements[key]
            if not amount:
                continue
            matching = (
                [leg]
                if leg and leg.counterpart == state["iacuc"] and leg.direction == direction
                else by_relationship.get((source, state["iacuc"], direction), ())
            )
            # Older standalone mirrors may have a noncanonical row ID but still name the source sheet.
            for origin in matching:
                matched = min(amount, origin.count - origin.matched)
                origin.matched += matched
                amount -= matched
                if not amount:
                    break
            if source in states and states[source]["field"] != state["field"]:
                # The exact origin gives the unit. No implicit conversion between animals and cages.
                movements[key] = 0
        return

    for contribution, key, amount in tuple(_contributions(row, movements)):
        leg = by_contribution.get(contribution)
        if leg:
            leg.matched = min(leg.matched + amount, leg.count)
            if leg.field != state["field"]:
                movements[key] -= amount


def resolve_daily_balances(sheets, units, days, normalize_iacuc):
    """Drive both settlement calculation and custom-price validation from one daily ledger."""
    states = {}
    sheet_by_iacuc = {}
    balances = {}
    for sheet in sheets:
        sheet_id = sheet.get("id")
        iacuc = normalize_iacuc(sheet.get("iacuc", "")).upper()
        rows_by_date = defaultdict(list)
        for row in sheet.get("rows", []):
            rows_by_date[row.get("date", "")].append(row)
        states[sheet_id] = {
            "iacuc": iacuc,
            "field": movement_field(sheet, units[sheet_id]),
            "rowsByDate": rows_by_date,
            "animalCount": row_count(sheet.get("initialAnimalCount")) or 0,
            "cageCount": row_count(sheet.get("initialCageCount")) or 0,
        }
        if iacuc:
            sheet_by_iacuc.setdefault(iacuc, sheet_id)
        balances[sheet_id] = {}

    for day in days:
        rows = [(key, row) for key, state in states.items() for row in state["rowsByDate"].get(day, ())]
        transfers, contributions, mirrors, relationships = _source_transfers(rows, states, normalize_iacuc)
        recorded = set()
        for key, row in rows:
            state = states[key]
            movements = _row_movements(row)
            _mirror_movements(state, row, movements, contributions, mirrors, relationships, states)
            state["animalCount"], state["cageCount"] = apply_quantity_row(
                state["animalCount"],
                state["cageCount"],
                row,
                state["field"],
                added=movements["addedCount"],
                removed=movements["removedCount"],
            )
            if row_count(row.get(state["field"])) is not None:
                recorded.add(key)

        deltas = defaultdict(int)
        for transfer in transfers:
            peer_id = sheet_by_iacuc.get(transfer.counterpart)
            peer = states.get(peer_id)
            amount = max(transfer.count - transfer.matched, 0)
            if peer and peer_id not in recorded and peer["field"] == transfer.field and amount:
                deltas[peer_id] += amount if transfer.direction == _OUT else -amount
        for key, delta in deltas.items():
            state = states[key]
            field = state["field"]
            state[field] = max(state[field] + delta, 0)
        for key, state in states.items():
            balances[key][day] = {"animalCount": state["animalCount"], "cageCount": state["cageCount"]}
    return balances
