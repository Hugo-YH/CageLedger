"""Monthly cage and animal balances with separate movements from the saved quantity calendar."""

import json
from collections import defaultdict
from functools import partial

from server_app.performance import measure_stage
from server_app.repositories.person_names import split_person_names
from server_app.shared.concurrency import require_exact_version
from server_app.shared.quantity_balances import movement_field, row_count

from . import page_cache, repository
from .arrivals import today
from .ledger import last_date, operating_cage_days, single_housing_sheet
from .projection import digest
from .report_daily import FACILITIES, known_sum, location
from .room_monthly import LAYOUT, RoomReports, inventory_days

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


def _movement(row, field, animal_source):
    """An old mirror on an animal sheet can contain movements in cages."""
    raw = row.get(field)
    if raw in (None, ""):
        return 0, False
    count = row_count(raw)
    if count is None:
        return None, True
    if not count:
        return 0, False
    source = row.get("transferSourceSheetId")
    if source and not animal_source(source):
        return None, True
    missing = False
    direction = "out_to_in" if field == "addedCount" else "in_to_out"
    contributions = row.get("transferMirrorContrib") or {}
    if not isinstance(contributions, dict):
        return None, True
    for key, value in contributions.items():
        parts = key.rsplit(":", 3)
        if len(parts) != 4 or parts[-1] not in ("out_to_in", "in_to_out"):
            return None, True
        if parts[-1] != direction or animal_source(parts[0]):
            continue
        # Keep the separately recorded local part of a merged row.
        amount = row_count(value)
        if amount is None or amount > count:
            return None, True
        if amount:
            missing = True
            count -= amount
    return (count or None) if missing else count, missing


def _add_movement(total, value):
    # An invalid row cannot manufacture a recorded zero or erase another row's movement.
    if total is None or value is None:
        return total or value or None
    return total + value


def _opening(sheet, first_rows, detailed, single_housing):
    cages = row_count(sheet.get("initialCageCount")) or None
    animals = (row_count(sheet.get("initialAnimalCount")) or None) if detailed else None
    # A day-one balance can supply a missing opening only before the first movement.
    for row in first_rows:
        if any(row.get(k) not in (None, "", 0, "0") for k in ("addedCount", "removedCount")):
            break
        if animals is None and detailed:
            animals = row_count(row.get("animalCount"))
        if cages is None:
            cages = row_count(row.get("cageCount"))
    if cages is None and single_housing:
        cages = animals
    return cages, animals


def _animal_day(rows, animals, animal_source, room_row):
    added = removed = 0
    missing = False
    for row in rows:
        incoming, invalid_in = _movement(row, "addedCount", animal_source)
        outgoing, invalid_out = _movement(row, "removedCount", animal_source)
        if room_row is not None:
            room_row.add_movement(row, incoming, outgoing, invalid_in, invalid_out)
        added = _add_movement(added, incoming)
        removed = _add_movement(removed, outgoing)
        missing |= invalid_in or invalid_out
        # Recorded balances take precedence, even when they differ from recorded movements.
        if row.get("animalCount") not in (None, ""):
            animals = row_count(row["animalCount"])
        elif invalid_in or invalid_out:
            animals = None
        elif animals is not None:
            animals = row_count(animals + incoming - outgoing)
    return animals, added, removed, missing


def _include_sheet(sheet, length, single_housing, animal_source, groups, room_row):
    """Fold each sheet into its scope, principal and protocol in one calendar traversal."""
    detailed = movement_field(sheet) == "animalCount"
    missing = not detailed
    cage_days = None
    animals = added = removed = None
    for index, (cages, _, rows) in enumerate(operating_cage_days(sheet, length, single_housing)):
        if index == 0:
            opening, animals = _opening(sheet, rows, detailed, single_housing)
            for group in groups:
                group.cages.add_opening(opening)
                group.animals.add_opening(animals)
        if detailed:
            animals, added, removed, incomplete = _animal_day(rows, animals, animal_source, room_row)
            missing |= incomplete
        elif room_row is not None:
            for row in rows:
                room_row.add_note(row)
        if room_row is not None:
            room_row.add_day(index, cages)
        if cages is not None:
            cage_days = (cage_days or 0) + cages
        for group in groups:
            group.add_day(index, cages, animals, added, removed)
    for group in groups:
        group.count += 1
        group.missing += missing
    if room_row is not None:
        room_row.finish_sheet(sheet, detailed, animals)
    return opening, cage_days, cages


def _merge_opening(total, value):
    return total + value if total is not None and value is not None else None


def _average(total, recorded):
    return total / recorded if total is not None and recorded else None


class _Balance:
    """Partial days use known balances. An opening must cover every sheet to support comparisons."""

    def __init__(self, length):
        self.opening = 0
        self.recorded = 0
        self.days = [None] * length
        self.coverage = [0] * length

    def add_opening(self, value):
        self.opening = _merge_opening(self.opening, value)

    def add_day(self, index, value):
        if value is not None:
            if not self.coverage[index]:
                self.recorded += 1
            self.coverage[index] += 1
            self.days[index] = (self.days[index] or 0) + value

    def summary(self, count, denominator, total):
        # Every recorded day has at least one contributing sheet. Subtract
        # the complete days, including dates with a recorded balance of zero.
        return {
            "opening": self.opening if count else None,
            "days": self.days,
            "recordedDays": self.recorded,
            "partialDays": self.recorded - self.coverage.count(count) if count else 0,
            "average": _average(total, denominator),
            "closing": self.days[-1],
        }


class _Trend:
    def __init__(self, length):
        self.count = self.missing = 0
        self.cages = _Balance(length)
        self.animals = _Balance(length)
        self.added = [None] * length
        self.removed = [None] * length

    def add_day(self, index, cages, animals, added, removed):
        self.cages.add_day(index, cages)
        self.animals.add_day(index, animals)
        if added is not None:
            self.added[index] = (self.added[index] or 0) + added
        if removed is not None:
            self.removed[index] = (self.removed[index] or 0) + removed

    def summary(self, scope):
        # Keep the full selection's denominator at all three levels, independently per unit.
        cage_days = known_sum(self.cages.days)
        return {
            **self.cages.summary(self.count, scope.cages.recorded, cage_days),
            "closingComplete": self.count > 0 and self.cages.coverage[-1] == self.count,
            "cageDays": cage_days,
            "animals": self.animals.summary(self.count, scope.animals.recorded, known_sum(self.animals.days)),
            "added": self.added,
            "removed": self.removed,
            "sheetCount": self.count,
            "movementMissingSheets": self.missing,
        }


def _share(part, total):
    return part / total if total and part is not None else None


def _contribution(trend, scope, total):
    measures = trend.summary(scope)
    return {**measures, "share": _share(measures["cageDays"], total)}


def _usage_order(row, key):
    return (row["cageDays"] is None, -(row["cageDays"] or 0), row[key])


def _protocol(code, group, rooms, scope, total):
    series, owners, room_totals = group
    measures = _contribution(series, scope, total)
    usage = [
        {
            **rooms[key],
            "opening": opening,
            "average": _average(count, scope.cages.recorded),
            "closing": closing,
            "cageDays": count,
            "share": _share(count, measures["cageDays"]),
        }
        for key, (opening, count, closing) in room_totals.items()
    ]
    usage.sort(key=lambda row: _usage_order(row, "id"))
    return {
        "iacuc": code,
        "owner": "、".join(dict.fromkeys(owners)),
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
        for day, (cages, inferred, _) in enumerate(operating_cage_days(sheet, length, True), 1)
        if inferred
    }


def snapshot(conn, body, *, export=False):
    return prepare_snapshot(conn, body, export=export)()


def prepare_snapshot(conn, body, *, export=False, room_only=False):
    """Capture one SQLite snapshot. No database access during aggregation or lock waits."""
    period = body.get("period")
    current = today()
    if not isinstance(period, str) or len(period) != 7 or period > current[:7]:
        raise ValueError("请选择不晚于本月的有效月份")
    cutoff = min(last_date(period), current)
    filters = {key: _selection(body, key) for key in ("facilities", "roomIds")}
    days = inventory_days(cutoff) if period < current[:7] else []
    # Keep the source rows for mirrors even when their rooms are outside the selection.
    with measure_stage("husbandry.sheets"):
        rows = {row["id"]: row for row in repository.monthly_quantity_sheets(conn, period)}
    build = partial(_aggregate, rows, period, cutoff, filters, days, body, export, room_only)
    if (
        not export
        and conn.in_transaction
        and not conn.total_changes
        and conn.execute("PRAGMA query_only").fetchone()[0]
    ):
        return partial(page_cache.monthly_preview, rows, (VIEW, period, cutoff, filters, days), build)
    return build


@measure_stage("husbandry.aggregate")
def _aggregate(rows, period, cutoff, filters, days, body, export, room_only):
    length = int(cutoff[-2:])
    facilities, room_ids = set(filters["facilities"]), set(filters["roomIds"])
    rooms = {}
    sources = []
    mirror_sources = {}

    def animal_source(key):
        if not isinstance(key, str):
            return False
        if key not in mirror_sources:
            source = rows.get(key)
            payload = json.loads(source["payload"]) if source is not None else None
            mirror_sources[key] = (
                payload is not None and movement_field(payload) == "animalCount",
                location(payload)["iacuc"] if payload is not None else "",
            )
        return mirror_sources[key][0]

    room_reports = RoomReports(length, mirror_sources) if export and body.get("layout") == LAYOUT else None
    scope = _Trend(length)
    by_pi = defaultdict(lambda: (_Trend(length), defaultdict(lambda: (_Trend(length), [], {}))))
    for row in rows.values():
        room = _room(row)
        room_id = room["id"]
        rooms.setdefault(room_id, room)
        if (facilities and room["facility"] not in facilities) or (room_ids and room_id not in room_ids):
            continue
        sheet = json.loads(row["payload"])
        profile = {
            "name": room["name"],
            "defaultSpecies": row["defaultSpecies"],
            "defaultBillingItem": row["defaultBillingItem"],
            "billingProfileConfirmed": row["billingProfileConfirmed"],
        }
        single_housing = single_housing_sheet(sheet, profile)
        sources.append(digest([row["id"], room_id, sheet, single_housing]))
        place = location(sheet)
        room_row = room_reports.entry(room_id, place) if room_reports is not None else None
        if room_row is not None and room_only:
            # The room workbook needs the same balances, mirror evidence and version,
            # but never reads the chart series or the principal/protocol rankings.
            _include_sheet(sheet, length, single_housing, animal_source, (), room_row)
            continue
        principal, by_iacuc = by_pi[place["pi"]]
        protocol, owners, room_totals = by_iacuc[place["iacuc"]]
        owners.extend(split_person_names(sheet.get("owner")))
        opening, cage_days, closing = _include_sheet(
            sheet, length, single_housing, animal_source, (scope, principal, protocol), room_row
        )
        room_opening, room_days, room_closing = room_totals.get(room_id, (0, None, None))
        room_totals[room_id] = (
            _merge_opening(room_opening, opening),
            known_sum((room_days, cage_days)),
            known_sum((room_closing, closing)),
        )

    options = sorted(rooms.values(), key=lambda r: (r["facility"], r["name"], r["id"]))
    # Disambiguate against the complete month's list, so filtering cannot renumber a room.
    counts = defaultdict(int)
    reserved = {(r["facility"], r["name"]) for r in options}
    for room in options:
        key = (room["facility"], room["name"])
        counts[key] += 1
        if counts[key] > 1:
            while (room["facility"], f"{room['name']}（{counts[key]}）") in reserved:
                counts[key] += 1
            room["displayName"] = f"{room['name']}（{counts[key]}）"
    version = digest([VIEW, period, cutoff, filters, options, sources, mirror_sources, days])
    if export:
        require_exact_version(version, body.get("version"), "数量表或筛选范围已变化，请刷新后重新导出")
    metadata = {
        "period": period,
        "asOf": cutoff,
        "inventoryDays": days,
        "version": version,
    }
    if room_reports is not None and room_only:
        return dict(metadata, view=VIEW, filters=filters, roomReports=room_reports.render(options))
    totals = scope.summary(scope)
    principals = []
    for pi, (principal, by_iacuc) in by_pi.items():
        measures = _contribution(principal, scope, totals["cageDays"])
        protocols = [_protocol(code, group, rooms, scope, measures["cageDays"]) for code, group in by_iacuc.items()]
        protocols.sort(key=lambda row: _usage_order(row, "iacuc"))
        principals.append({"pi": pi, **measures, "protocols": protocols})
    principals.sort(key=lambda row: _usage_order(row, "pi"))
    result = {
        **metadata,
        "options": {"rooms": options},
        **totals,
        "principals": principals,
    }
    if export:
        result.update(view=VIEW, filters=filters, coverage=scope.cages.coverage)
        if room_reports is not None:
            result["roomReports"] = room_reports.render(options)
    return result
