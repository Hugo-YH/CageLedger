"""Plain-language comparisons use raw daily totals, never rounded monthly averages."""

from calendar import monthrange
from decimal import ROUND_HALF_UP, Decimal

from .report_daily import known_sum

SERIES = (
    ("笼", "cageDays", "completeDays"),
    ("只", "animalDays", "animalCompleteDays"),
)


def _full_month(row, key):
    period = row["period"]
    days = monthrange(int(period[:4]), int(period[5:]))[1]
    return row[key] == days


def _rate(row, key):
    return Decimal(row[key]) / row["calendarDays"]


def _tenths(amount):
    return amount.quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)


def _change(current, previous, unit, key):
    before = _rate(previous, key)
    after = _rate(current, key)
    label = f"日均{unit}数"
    if before == after:
        return f"{label}持平"
    if not before:
        return f"{label}由 0 增至 {_tenths(after):,}"
    difference = _tenths(abs(after - before) * 100 / before)
    amount = f"{difference}%" if difference else "不足 0.1%"
    return f"{label}{'增加' if after > before else '减少'} {amount}"


def _monthly(current, previous):
    end = monthrange(*map(int, current["period"].split("-")))[1]
    if current["calendarDays"] != end:
        return "本月尚未结束，暂不计算整月环比。"
    if previous is None or not previous["sheetCount"]:
        return "上月没有符合筛选条件的数量表，暂不计算环比。"
    compared = [
        _change(current, previous, unit, key)
        for unit, key, complete in SERIES
        if _full_month(current, complete) and _full_month(previous, complete)
    ]
    if not compared:
        return "两个月的记录未达到整月完整条件，暂不计算环比。"
    suffix = "。另一项有缺报。" if len(compared) == 1 else "。"
    return "与上月相比，" + "，".join(compared) + suffix


def _annual(months):
    observations = []
    for unit, key, complete in SERIES:
        full = [r for r in months if _full_month(r, complete)]
        if not full:
            continue
        highest = max(full, key=lambda r: _rate(r, key))
        rate = _rate(highest, key)
        month = int(highest["period"][5:])
        count = len(full)
        if count == 1:
            observations.append(f"仅 {month} 月{unit}数完整，日均 {_tenths(rate):,} {unit}")
        elif all(_rate(r, key) == rate for r in full):
            observations.append(f"{count} 个完整月日均{unit}数相同（{_tenths(rate):,} {unit}）")
        else:
            observations.append(f"在 {count} 个完整月中，{month} 月日均{unit}数最高（{_tenths(rate):,} {unit}）")
    return "。".join(observations) + "。" if observations else "尚无记录完整的自然月，暂不比较月均负荷。"


def peak_contribution(rows, peak):
    """Use the selected scope's peak date, even when a room peaked on a different day."""
    values = [row.days[int(peak[-2:]) - 1].get("cages") for row in rows if peak and row.month == peak[:7]]
    return {
        "scopePeakDate": peak,
        "scopePeakCages": known_sum(values),
        "scopePeakMissing": values.count(None) if values else None,
    }


def interpretation(period, scope, overview, rooms):
    current = next(r for r in overview if r["period"] == period and r["facility"] == scope)
    months = [r for r in overview if r["facility"] == scope and r["period"] != period]
    comparison = _annual(months) if len(period) == 4 else _monthly(current, next(iter(months), None))
    if not current["sheetCount"]:
        comparison = "本期没有符合筛选条件的数量表，无法比较在养负荷。"
    known = [row for row in rooms if row["period"] == period and row["scopePeakCages"] is not None]
    known.sort(key=lambda row: (-row["scopePeakCages"], row["facilityName"], row["roomName"]))
    note = "本期没有笼数登记，无法确定高峰日期。"
    if known and current["recordedMaxCages"] == 0:
        note = "本期有笼数记录的日期均为零笼。"
    elif known:
        top = known[0]
        name = top["roomName"] or "房间待核"
        if top["facilityName"]:
            name = top["facilityName"] + " · " + name
        value = top["scopePeakCages"]
        share = _tenths(Decimal(value) * 100 / current["recordedMaxCages"])
        note = f"{current['recordedMaxDate'][5:]} 首次达到本期最高笼数，{len(known)} 个房间有记录。{name} 当日 {value:,} 笼，占已知笼数 {share}%。"
    return {"comparison": comparison, "peak": note}
