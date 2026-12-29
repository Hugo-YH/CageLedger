"""Room workbook rows projected from the same calendar as the monthly trend."""

from calendar import FRIDAY
from collections import Counter, defaultdict
from datetime import date

from server_app.shared import clean_text
from server_app.shared.quantity_balances import row_count

from .arrivals import norm
from .ledger import INCOMING, OUTGOING
from .report_sections import CHANGES

LAYOUT = "roomMonthly"


def inventory_days(cutoff):
    """For a closed month, include the final day exactly once, even on a Friday."""
    end = date.fromisoformat(cutoff)
    first = 1 + (FRIDAY - end.replace(day=1).weekday()) % 7
    return [*range(first, end.day, 7), end.day]


def _counterparts(row, incoming, count, sources):
    """For merged rows the last peer text can be stale after one contribution was removed."""
    source_id = row.get("transferSourceSheetId")
    if source_id:
        yield sources[source_id][1], count
        return
    direction = "out_to_in" if incoming else "in_to_out"
    parts = []
    for key, value in (row.get("transferMirrorContrib") or {}).items():
        source, _, _, leg = key.rsplit(":", 3)
        if leg != direction:
            continue
        amount = row_count(value)
        if amount is None:
            yield "", count
            return
        if amount:
            parts.append((sources[source][1], amount))
    if not parts:
        yield norm(row.get("transferInFromIacuc" if incoming else "transferOutToIacuc")), count
        return
    remainder = count - sum(amount for _, amount in parts)
    if remainder < 0:
        yield "", count
        return
    yield from parts
    if remainder:
        yield "", remainder


class _RoomRow:
    def __init__(self, length, sources):
        self.days = [None] * length
        self.closing = None
        self.has_animals = False
        self.movements = Counter()
        self.incomplete = set()
        self.notes = []
        self.sources = sources
        self.transfers = Counter()
        self.unconfirmed = set()

    def add_day(self, index, cages):
        if cages is not None:
            self.days[index] = (self.days[index] or 0) + cages

    def add_note(self, row):
        note = clean_text(row.get("notes"))
        if note:
            self.notes.append(f"{row['date'][5:]} {note}")

    def add_movement(self, row, incoming, outgoing, invalid_in, invalid_out):
        self.add_note(row)
        for side, mapping, count, invalid in (
            ("added", INCOMING, incoming, invalid_in),
            ("removed", OUTGOING, outgoing, invalid_out),
        ):
            kind = clean_text(row.get(side + "Type"))
            if count == 0 and not invalid:
                if not kind or row.get(side + "Count") not in (None, ""):
                    continue
                invalid = True
            category = mapping.get(kind)
            if not category:
                self.notes.append("增减类型待核")
                self.incomplete.update(mapping.values())
                continue
            if invalid:
                self.notes.append("增减数量或单位待核")
                self.incomplete.add(category)
            if not count:
                continue
            self.movements[category] += count
            if category in ("transferIn", "transferOut") and not invalid:
                for peer, amount in _counterparts(row, category == "transferIn", count, self.sources):
                    key = row["date"], category, peer
                    self.transfers[key] += amount
                    # A withdrawn last contribution can leave the manual peer field behind.
                    if (
                        peer
                        and row.get("cageCount") is None
                        and not (row.get("transferSourceSheetId") or row.get("transferMirrorContrib"))
                    ):
                        self.unconfirmed.add(key)

    def finish_sheet(self, sheet, detailed, animals):
        if not detailed:
            self.notes.append("含仅登记笼数的表，动物只数仅计已知值")
            return
        self.has_animals = True
        if animals is None:
            self.notes.append("期末只数缺失")
            return
        self.closing = (self.closing or 0) + animals
        close = sheet.get("husbandry") or {}
        if close.get("status") != "confirmed" or not close.get("at") or close["at"] != sheet.get("updatedAt"):
            self.notes.append("期末只数待确认")

    def render(self, pi, iacuc):
        # Keep known subtotals, but never imply a known zero for a missing category.
        notes = list(dict.fromkeys(self.notes))
        for (day, category, peer), count in sorted(self.transfers.items()):
            if category == "transferIn":
                text = f"从 {peer} 转入 {count} 只" if peer else f"转入 {count} 只，来源待核"
            else:
                text = f"转出至 {peer} {count} 只" if peer else f"转出 {count} 只，去向待核"
            if (day, category, peer) in self.unconfirmed:
                text += "（对方按原表登记，待核）"
            notes.append(f"{day[5:]} {text}")
        movements = []
        for key in CHANGES:
            value = self.movements[key]
            missing = not self.has_animals or (key in self.incomplete and not value)
            movements.append(None if missing else value)
        return {
            "pi": pi,
            "iacuc": iacuc,
            "days": self.days,
            "closing": self.closing,
            "movements": movements,
            "notes": "\n".join(notes),
        }


class RoomReports:
    def __init__(self, length, sources):
        self.groups = defaultdict(lambda: defaultdict(lambda: _RoomRow(length, sources)))

    def entry(self, room_id, place):
        return self.groups[room_id][place["pi"], place["iacuc"]]

    def render(self, rooms):
        return [
            {**room, "rows": [row.render(*key) for key, row in sorted(self.groups[room["id"]].items())]}
            for room in rooms
            if room["id"] in self.groups
        ]
