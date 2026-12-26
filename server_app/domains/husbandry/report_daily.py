"""Daily balances and stock counts within one filtered report snapshot."""

from calendar import monthrange
from collections import defaultdict
from collections.abc import Sequence
from datetime import date

from server_app.domains.iacuc.rules import normalize_iacuc_number

FACILITIES = {"zhujiang": "珠江新城", "bioisland": "生物岛", "": "设施待核对", "all": "合计"}


def calendar_days(month, today):
    end = monthrange(int(month[:4]), int(month[5:]))[1]
    if month == today[:7]:
        end = int(today[-2:])
    return tuple(f"{month}-{day:02}" for day in range(1, end + 1))


def date_type(day: str) -> str:
    value = date.fromisoformat(day)
    friday = value.weekday() == 4
    month_end = value.day == monthrange(value.year, value.month)[1]
    if friday and month_end:
        return "周五、月末"
    return "周五" if friday else "月末" if month_end else ""


def known_sum(values):
    """Do not turn an entirely missing measure into zero."""
    total = None
    for value in values:
        if value is not None:
            total = (total or 0) + value
    return total


def rounded_average(total, days):
    """Round once, half up, using the original non-negative integer counts."""
    if total is None or not days:
        return None
    return (total + days // 2) // days


def location(row):
    facility = row.get("facility") or ""
    code = row.get("iacuc", "")
    if not (isinstance(code, str) and code.isalnum()):
        code = normalize_iacuc_number(code)
    return {
        "facility": facility,
        "facilityName": FACILITIES.get(facility, facility),
        "roomId": row.get("roomId") or "",
        "roomName": row.get("roomName") or "",
        "species": row.get("species") or "",
        "iacuc": code.upper(),
        "pi": (row.get("pi") or "").strip(),
    }


def criteria(filters):
    """Normalize once. A note without an IACUC number leaves the filter unset."""
    selection = []
    for key in ("facility", "roomId", "species", "iacuc", "pi"):
        value = filters.get(key)
        if key == "iacuc" and value:
            value = normalize_iacuc_number(value).upper()
        if value:
            selection.append((key, value))
    return tuple(selection)


def matches(row, criteria):
    for key, value in criteria:
        if value != row[key]:
            return False
    return True


class Sheet:
    """One row per saved sheet; daily entries are references to the original snapshot."""

    __slots__ = ("active", "animals", "cages", "days", "issues", "month", "place", "row")

    def __init__(self, row, place, dates):
        self.row = row
        self.place = place
        self.month = row["month"]
        indexed = {item["date"]: item for item in row["days"]}
        self.days = tuple(indexed.get(day, {}) for day in dates)
        self.active = any(_present(item) for item in self.days)
        self.issues = list(row.get("issues") or [])
        # A partial month is cut off today, never at a scheduled future entry.
        source = self.days[-1] if any(day > dates[-1] for day in indexed) else row
        self.cages = source.get("cages")
        self.animals = source.get("animals") if row.get("confirmed") else None
        if not row.get("confirmed"):
            self.issues.append("期末只数未确认")
        elif self.animals is None:
            self.issues.append("期末只数缺失")
        if any(item.get("cages") is None for item in self.days):
            self.issues.append("逐日笼数缺报")
        if not place["roomId"] or not place["facility"] or not place["species"]:
            self.issues.append("房间、设施或物种待核对")
        if not place["iacuc"] or not place["pi"]:
            self.issues.append("项目负责人或伦理号待核对")
        self.issues = list(dict.fromkeys(self.issues))


def _joined(sheets, key):
    return "、".join(sorted({sheet.place[key] for sheet in sheets if sheet.place[key]}))


def _group(sheets):
    first = sheets[0]
    return {
        **first.place,
        "period": first.month,
        "sheetId": first.row["id"] if len(sheets) == 1 else "",
        "species": _joined(sheets, "species"),
        "pi": _joined(sheets, "pi"),
        "sheetCount": len(sheets),
    }, sheets


def _day_record(group, entry, weekly):
    base, sheets = group
    index, day, label = entry
    parts = [sheet.days[index] for sheet in sheets]
    totals = {
        key: known_sum(item.get(key) for item in parts)
        for key in ("animals", "cages", "originalCages", "derivedCages", "added", "removed")
    }
    missing = [
        f"{name}缺报 {count} 张"
        for key, name in (("animals", "只数"), ("cages", "笼数"))
        if (count := sum(item.get(key) is None for item in parts))
    ]
    if weekly and "月末" in label:
        totals["animals"] = known_sum(sheet.animals for sheet in sheets)
        if any(sheet.animals is None for sheet in sheets):
            missing.append("月末只数仅计已确认")
    if (
        base["facility"] == "bioisland"
        and base["species"] == "豚鼠"
        and any(item.get("cages") is None for item in parts)
    ):
        missing.append("豚鼠笼数待补")
    if any(item.get("cageConflict") for item in parts):
        missing.append("登记笼数与只数不符，已按一只一笼折算，请核对")
    return {**base, "date": day, "dateType": label, **totals, "status": "；".join(missing)}


def _entry(blocks, index):
    for entries, groups in blocks:
        day, group = divmod(index, len(groups))
        if day < len(entries):
            return groups[group], entries[day]
        index -= len(entries) * len(groups)
    raise IndexError(index)


class DailyRows(Sequence):
    """Slice by date and project without building a year of expanded dictionaries."""

    @staticmethod
    def group_months(by_month, calendars):
        """Both the daily and the Friday views use the same sorted projects and dates."""
        blocks = []
        for month, dates in calendars.items():
            groups = defaultdict(list)
            for sheet in by_month.get(month, ()):
                p = sheet.place
                groups[(p["facility"], p["roomId"] or p["roomName"], p["iacuc"])].append(sheet)
            if groups:
                entries = [(i, day, date_type(day)) for i, day in enumerate(dates)]
                blocks.append((entries, [_group(groups[key]) for key in sorted(groups)]))
        return blocks

    def __init__(self, blocks, *, weekly=False):
        self.weekly = weekly
        self.blocks = [([entry for entry in days if entry[2]], groups) for days, groups in blocks] if weekly else blocks
        self.count = sum(len(days) * len(groups) for days, groups in self.blocks)

    def __len__(self):
        return self.count

    def __iter__(self):
        for entries, groups in self.blocks:
            for entry in entries:
                for group in groups:
                    yield _day_record(group, entry, self.weekly)

    def __getitem__(self, key):
        if isinstance(key, slice):
            return [self[index] for index in range(*key.indices(self.count))]
        index = key + self.count if key < 0 else key
        if not 0 <= index < self.count:
            raise IndexError(key)
        return _day_record(*_entry(self.blocks, index), self.weekly)

    def plan(self, positions):
        """Persist group membership, not a calendar multiplied by all sheets."""
        return self.weekly, [
            (entries, [[positions[id(sheet.row)] for sheet in sheets] for _, sheets in buckets])
            for entries, buckets in self.blocks
        ]

    @staticmethod
    def read_page(plan, start, stop, load):
        weekly, blocks = plan
        groups = {}
        records = []
        for index in range(start, stop):
            positions, entry = _entry(blocks, index)
            # The same group may appear on multiple dates within the page.
            key = tuple(positions)
            if key not in groups:
                groups[key] = _group([load(position) for position in positions])
            records.append(_day_record(groups[key], entry, weekly))
        return records


def _present(item):
    return (item.get("cages") or 0) > 0 or (item.get("animals") or 0) > 0


def _counts(sheets):
    return tuple(len({sheet.place[key] for sheet in sheets if sheet.place[key]}) for key in ("pi", "iacuc"))


def operations(sheets, calendars):
    """Compute peaks *after* combining same-day balances, never by adding individual peaks."""
    totals = defaultdict(int)
    animal_totals = defaultdict(int)
    gaps, animal_gaps = set(), set()
    active, closing, current = [], [], []
    end = max(calendars)
    for sheet in sheets:
        for day, item in zip(calendars[sheet.month], sheet.days, strict=True):
            cages = item.get("cages")
            if cages is None:
                gaps.add(day)
            else:
                totals[day] += cages
            value = item.get("animals")
            if value is None:
                animal_gaps.add(day)
            else:
                animal_totals[day] += value
        if sheet.active:
            active.append(sheet)
        if sheet.month == end:
            closing.append(sheet)
            if (sheet.cages or 0) > 0 or (sheet.animals or 0) > 0:
                current.append(sheet)
    # A late first entry cannot turn the other projects' recorded cages into a missing day.
    # No entry at all is still unknown. An explicitly registered zero is a real observation.
    recorded = sorted(totals)
    cage_days = sum(totals.values()) if recorded else None
    recorded_peak = max(recorded, key=totals.get, default=None)
    complete = [day for day in recorded if day not in gaps]
    day_count = sum(map(len, calendars.values()))
    # Nearest rank on dates with a cage balance for every existing sheet.
    distribution = sorted(totals[day] for day in complete)
    p95 = distribution[(95 * len(distribution) - 1) // 100] if distribution else None
    animal_days = sum(animal_totals.values()) if animal_totals else None
    animal_peak = max(sorted(animal_totals), key=animal_totals.get, default=None)
    maximum = max(complete, key=totals.get, default=None)
    minimum = min(complete, key=totals.get, default=None)
    pi, iacuc = _counts(active)
    end_pi, end_iacuc = _counts(current)
    return {
        "sheetCount": len(sheets),
        "cageDays": cage_days,
        "calendarDays": day_count,
        "p95Cages": p95,
        "animalDays": animal_days,
        "animalRecordedDays": len(animal_totals),
        "animalCompleteDays": len(animal_totals.keys() - animal_gaps),
        "recordedAvgAnimals": rounded_average(animal_days, len(animal_totals)),
        "recordedMaxAnimals": animal_totals.get(animal_peak),
        "recordedMaxAnimalDate": animal_peak,
        "roomCount": len({s.place["roomId"] for s in active if s.place["roomId"]}) if sheets else None,
        "speciesCount": len({s.place["species"] for s in active if s.place["species"]}) if sheets else None,
        "closingSheets": len(closing),
        "confirmedSheets": sum(s.animals is not None for s in closing),
        "movementSheets": sum(s.row.get("purchased") is not None for s in sheets),
        "uncategorizedSheets": sum("增减类型待核" in s.issues or "增减数量无效" in s.issues for s in sheets),
        "duplicateSheets": sum("同房间同伦理有多张表，请核对" in s.issues for s in sheets),
        "recordedDays": len(recorded),
        "recordedAvgCages": rounded_average(cage_days, len(recorded)),
        "recordedMaxCages": totals.get(recorded_peak),
        "recordedMaxDate": recorded_peak,
        "avgCages": rounded_average(sum(totals[day] for day in complete), len(complete)),
        "maxCages": totals.get(maximum),
        "maxDate": maximum,
        "minCages": totals.get(minimum),
        "minDate": minimum,
        "completeDays": len(complete),
        "missingDays": day_count - len(complete),
        "piCount": pi if sheets else None,
        "iacucCount": iacuc if sheets else None,
        "endPiCount": end_pi if closing else None,
        "endIacucCount": end_iacuc if closing else None,
        "animals": known_sum(sheet.animals for sheet in closing),
        "cages": known_sum(sheet.cages for sheet in closing),
        "registered": known_sum(sheet.days[-1].get("animals") for sheet in closing),
        "missingAnimals": sum(sheet.animals is None for sheet in closing) if closing else None,
        "missingCages": sum(sheet.cages is None for sheet in closing) if closing else None,
    }
