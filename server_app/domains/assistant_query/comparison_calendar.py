"""Resolve the two explicitly comparable Shanghai business periods in a question."""

import re
from calendar import monthrange
from dataclasses import replace
from datetime import date, timedelta

from .grounding import Period, calendar_periods, day_number

_MONTH = re.compile(r"月")
_WEEK = re.compile(r"周|星期|礼拜")
_WHOLE = re.compile(r"整(?:整)?(?:个)?(?:周|月|星期)|(?:周|月)(?:全期|整期|全月)|全(?:周|月)")
_NEGATED_MONTH = re.compile(
    r"(?:不(?:要|用|必)?|别)(?:按|看|比|算|取|把|拿|用|统计|比较|上个月|上月|的){0,4}(?:整(?:个)?月|全月)"
)
_DAY_NUM = r"(?:[0-9]{1,2}|[一二三四五六七八九十]{1,3})"
_MONTH_PHASE = re.compile(
    r"(?P<today>(?:(?:按|照|依|对齐|只算到|算到|截至|截止|到)?(?:今天|今日|这(?:个)?月|本月)"
    r"(?:的|这个|已经过的|已过的|已走过的)?(?:日号|号数|日期进度|进度|天数)))|"
    rf"(?:(?:各自|每月|每个月|两(?:个)?月|两边|两期)(?:都|各)?(?:只(?:看|算|取|比|统计))?|(?<=月)|(?<=月的))"
    rf"(?:前|头)(?P<first>{_DAY_NUM})(?:个自然)?天|"
    rf"(?:从[1一][号日](?:算)?到|到(?={_DAY_NUM}[日号]为止))(?P<through>{_DAY_NUM})[日号](?:为止)?|"
    r"(?P<same>(?:按|只比|比)?(?:相同|同一|同样|同)(?:日|月内)?进度)"
)
_YOY = re.compile(r"同比|去年同期|去年同(?:月|一周)|(?<![a-z0-9_.-])yoy(?![a-z0-9_.-])", re.I)
_CUTOFF_DAY = re.compile(
    r"(?:截至到?|截止到?|统计到|算到|只到|(?<=月)到)\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})[日号]"
)
_YEAR_WORD = re.compile(r"[0-9]{4}(?:年|-)|[〇零一二三四五六七八九]{4}年|前年|去年|今年|明年")
_MONTH_NAME = re.compile(r"(?:[0-9]{1,2}|[一二三四五六七八九十]{1,3})月份?")
_COMPARE = re.compile(
    r"环比|同比|相[比差]|[对比]比|比较|跟.{0,16}比|(?:比|较)(?:起|上|前|昨|去|本|这|下|今|[\d一二三四五六七八九十])|"
    r"(?:涨|降|增加|减少|上升|下降|变多|变少|多了|少了|增长|增多|变贵|省了|差了|翻倍)|"
    r"(?:多|少)(?:吗|没|在哪|多少)|(?:差额|差异|差距|差(?:了|着)?(?:多少|几)|变化|持平)|(?<![a-z0-9_.-])(?:vs|versus|pk|mom|yoy)(?![a-z0-9_.-])",
    re.I,
)


def asks_comparison(question):
    return bool(_COMPARE.search(question))


def _month_shift(day, amount):
    idx = day.year * 12 + day.month - 1 + amount
    year, m = divmod(idx, 12)
    return date(year, m + 1, min(day.day, monthrange(year, m + 1)[1]))


def _kind(period):
    if period.start.weekday() == 0 and (_WEEK.search(period.text) or period.end - period.start == timedelta(days=6)):
        return "week"
    if _MONTH.search(period.text) and period.start.day == 1:
        return "month"
    if period.start.day == 1 and period.end.day == monthrange(period.end.year, period.end.month)[1]:
        return "month"
    return "day" if period.start == period.end else "range"


def prior_period(period, yearly=False):
    kind = _kind(period)
    if kind == "week":
        # A business week always starts on Monday, including year over year.
        delta = timedelta(weeks=52 if yearly else 1)
        return Period("参照周", period.start - delta, period.end - delta)
    if kind == "month" or yearly:
        by = -12 if yearly else -1
        start, end = _month_shift(period.start, by), _month_shift(period.end, by)
        if kind == "month" and period.end.day == monthrange(period.end.year, period.end.month)[1]:
            end = end.replace(day=monthrange(end.year, end.month)[1])
        return Period("参照月" if kind == "month" else "去年同期", start, end)
    span = period.end - period.start + timedelta(days=1)
    return Period("上一期间", period.start - span, period.end - span)


def _direction(periods, question):
    current, reference = periods
    if len(periods) == 2:
        # “和昨天相比，今天…” names the baseline first. “昨天比今天…”
        # names the subject first, even though its date is earlier.
        before, _, rest = question.partition(current.text)
        between, _, tail = rest.partition(reference.text)
        if re.search(r"(?:和|跟|与|比起|对比|相比)\s*$", before) and re.search(r"相比|对比|比起来|[，,]", between):
            current, reference = reference, current
        elif (
            not re.search(r"(?<![对相])比(?!较)|相比|较|(?<![a-z])vs\.?(?![a-z])|versus", between, re.I)
            and not re.match(r"\s*(?:相?比(?:起来|较)?|对比)", tail)
            and not re.search(r"多还是少", tail)
        ):
            # For a neutral “十月和十一月的变化” report later minus earlier.
            current, reference = sorted(periods, key=lambda p: p.start, reverse=True)
    return current, reference


def _month_period(p):
    return not p.bound and p.start.day == 1 and p.end == p.start.replace(day=monthrange(p.start.year, p.start.month)[1])


_PREVIOUS = re.compile(r"上(?:一个|一|个)?(?P<unit>月|周|星期|礼拜)")
_PROGRESS = re.compile(
    r"(?:只(?:要|看)?(?:算|统计|累计)?到?|算到|累计到|截至|截止到?|对齐|按|照)?(?:跟|与|和)?"
    r"(?:今[天日]|本[月周]|这个月|这周)(?:的|这个|相同的?|一样的?|同样的?|一致的?)?"
    r"(?:月内进度|日号|号数|进度|已过天数)"
)
_NEGATED_WEEK = re.compile(r"(?:不(?:要|用)?|别)(?:按|比|看|算|取)?(?:整个?周|全周)")
_PRIOR_PHASE = re.compile(
    _PREVIOUS.pattern + r"(?:的)?"
    r"(?P<until>截至|截止到?|算到|到)?(?:与|跟)?(?:今(?:天|日)|本(?:月|周))?(?:的)?"
    r"(?P<phase>同期(?:进度|的?(?:这一天|那一天|同一天|当天|那天))?|今天|今日|同一(?:日|天|个星期几)|"
    r"相同进度|同进度|这个日号|这个号数|这一天|同一工作日)"
)


def prior_phase_window(question, today):
    """One previous month/week to the same elapsed day. A named single day stays a point."""
    attached = _PRIOR_PHASE.search(question)
    match = attached or _PREVIOUS.search(question)
    if not match or len(_PREVIOUS.findall(question)) != 1:
        return None
    negative = _NEGATED_MONTH.search(question) or _NEGATED_WEEK.search(question)
    progress = _PROGRESS.search(question)
    unresolved = re.search(r"(?:同(?:样|一|等)?|相同|对齐)(?:的|日)?进度|截[至止].{0,8}进度", question)
    if not (attached or progress or negative or unresolved):
        return None
    before, after = question[: match.start()], question[match.end() :]
    if progress:
        before, after = (part.replace(progress[0], " ") for part in (before, after))
    rest = before + " " + after
    if (
        asks_comparison(rest)
        or re.search(r"(?:和|与|跟|比|对照|相较)\s*$", before)
        or re.match(r"\s*(?:相比|比较|作比较|比起来)", after)
    ):
        return None
    if others := calendar_periods(rest, today):
        return () if all(p.text in {"今天", "今日"} for p in others) else None
    if negative:
        rest = rest.replace(negative[0], " ")
    if not (attached or progress) or _WHOLE.search(rest) or "工作日" in question:
        return ()
    exact = (
        attached
        and not attached["until"]
        and re.search(r"今日|今天|日号|号数|一天|那天|当天|同一日|星期几", attached["phase"])
    )
    if match["unit"] == "月":
        last = today.replace(day=1) - timedelta(days=1)
        if exact and today.day > last.day:
            return ()
        start, end = last.replace(day=1), last.replace(day=min(today.day, last.day))
    else:
        end = today - timedelta(days=7)
        start = end - timedelta(days=end.weekday())
    return (Period(match[0], end if exact else start, end),)


def month_phase_windows(question, today):
    """None means ordinary calendar rules; an empty tuple means the requested day needs clarification."""
    matches = list(_MONTH_PHASE.finditer(question))
    if not matches and not _NEGATED_MONTH.search(question):
        # Reuse already supported month-to-cutoff windows in the generic planner,
        # including its date hints. An unresolved day must never become a full month.
        if not re.search(
            r"截至|截止|算到|统计到|同期|进度|月内|月初|前\s*[0-9一二三四五六七八九十]+天|[号日](?:为止|之前|以前)",
            question,
        ):
            return None
        periods = calendar_periods(question, today)
        months = [p for p in periods if _month_period(p)]
        if not months or not (asks_comparison(question) or "同期" in question):
            return None
        bounds = [p for p in periods if p.bound]
        bare = [m for m in _CUTOFF_DAY.finditer(question) if not any(m[0] in p.text for p in periods)]
        if bounds or bare:
            return _month_cutoff_pair(question, today, periods, bounds, bare) or ()
        if "同期" in question and len(periods) == 2 and len(months) == 1:
            other = next(p for p in periods if p != months[0])
            if other.start.day == 1 and other.start < other.end and other.start.month == other.end.month:
                return align_pair(*_direction(periods, question), question, today) or ()
        return (
            None
            if len(months) != 2
            or not re.search(
                r"月初|进度|(?:初|前|头)\s*[0-9一二三四五六七八九十]+天|[号日](?:为止|之前|以前)",
                question,
            )
            else ()
        )
    subject = _MONTH_PHASE.sub(" ", _NEGATED_MONTH.sub(" ", question))
    months = calendar_periods(subject, today)
    if len(months) == 1 and _month_period(months[0]) and asks_comparison(question):
        months = (*months, prior_period(months[0], bool(_YOY.search(question))))
    if len(months) != 2 or not all(_month_period(p) for p in months) or months[0].start == months[1].start:
        return None
    days = {day_number(m["first"] or m["through"]) for m in matches if m["first"] or m["through"]}
    if any(m["today"] for m in matches) or not days and any(p.start <= today <= p.end for p in months):
        days.add(today.day)
    if len(days) != 1 or _WHOLE.search(subject):
        return ()
    day = days.pop()
    if not 1 <= day <= 31:
        return ()
    pair = tuple(Period(p.text, p.start, p.start.replace(day=min(day, p.end.day))) for p in _direction(months, subject))
    return pair if all(p.end <= today for p in pair) else ()


def ground_month_comparison(grounding, question, today):
    """Apply identical, locally verified windows to the workflow and the generic fallback."""
    windows = prior_phase_window(question, today)
    if windows is None:
        windows = month_phase_windows(question, today)
    if windows is None:
        return grounding
    return replace(grounding, periods=windows) if windows else None


def calendar_mentions(question, today):
    """Remove complete date literals longest-first so a month cannot eat the prefix of its cutoff."""
    mentions = [p.text for p in calendar_periods(question, today)]
    if single := prior_phase_window(question, today):
        mentions.append(single[0].text)
        mentions.extend(
            m[0] for pattern in (_PROGRESS, _NEGATED_MONTH, _NEGATED_WEEK) for m in pattern.finditer(question)
        )
    mentions.extend(m[0] for m in _CUTOFF_DAY.finditer(question))
    if month_phase_windows(question, today):
        mentions.extend(m[0] for pattern in (_MONTH_PHASE, _NEGATED_MONTH) for m in pattern.finditer(question))
    return sorted(set(mentions), key=len, reverse=True)


def _month_cutoff_pair(question, today, periods, open_days, bare):
    # One explicit inclusive day can close exactly one named calendar month.
    # Multiple cutoffs and unrelated periods do not describe a common comparison window.
    months = [p for p in periods if _month_period(p)]
    if len(open_days) + len(bare) != 1 or not 1 <= len(months) <= 2 or len(months) + len(open_days) != len(periods):
        return None
    if open_days:
        anchor = open_days[0]
        if anchor.bound != "lte" or anchor.start != anchor.end:
            return None
        cutoff = anchor.end
        # A repeated month in “2024年3月截至3月31日” belongs to the explicitly
        # named month. Never rewrite a year the user actually supplied.
        named = [p for p in months if p.start.month == cutoff.month and _YEAR_WORD.search(p.text)]
        if len(named) == 1 and not _YEAR_WORD.search(anchor.text):
            try:
                cutoff = cutoff.replace(year=named[0].start.year)
            except ValueError:
                return None
        matches = [p for p in months if (p.start.year, p.start.month) == (cutoff.year, cutoff.month)]
        if not matches and len(months) == 1:
            target = Period(anchor.text, cutoff.replace(day=1), cutoff)
            months.append(target)
            months.sort(key=lambda p: question.index(p.text))
        elif len(matches) == 1:
            target = matches[0]
        else:
            return None
    else:
        mention = bare[0]
        before = [p for p in months if question.index(p.text) < mention.start()]
        target = before[-1] if before else months[0]
        try:
            cutoff = target.start.replace(day=day_number(mention[1]))
        except ValueError:
            return None
    if cutoff > today or len({p.start for p in months}) != len(months):
        return None
    if len(months) == 1:
        months.append(prior_period(target, bool(_YOY.search(question))))
    reference = next(p for p in months if p != target)
    if _YEAR_WORD.search(target.text) and _MONTH_NAME.fullmatch(reference.text):
        # In “2024年1月…和12月同期” an adjacent bare month crosses the year.
        shift = (reference.start.month - target.start.month) % 12
        if shift in (1, 11):
            start = _month_shift(target.start, 1 if shift == 1 else -1)
            fixed = Period(reference.text, start, start.replace(day=monthrange(start.year, start.month)[1]))
            months[months.index(reference)] = fixed
            reference = fixed
    if reference.start > today:
        return None
    end = reference.end if _WHOLE.search(question) else reference.start.replace(day=min(cutoff.day, reference.end.day))
    if end > today or _WHOLE.search(question) and "同期" in question and end.day != cutoff.day:
        return None
    aligned = {
        target.start: Period(target.text, target.start, cutoff),
        reference.start: Period(reference.text, reference.start, end),
    }
    return tuple(aligned[p.start] for p in _direction(months, question))


def period_pair(question, today):
    if (phase := month_phase_windows(question, today)) is not None:
        return phase or None
    periods = calendar_periods(question, today)
    bounds = [p for p in periods if p.bound]
    bare = [m for m in _CUTOFF_DAY.finditer(question) if not any(m[0] in p.text for p in periods)]
    remainder = question
    for literal in sorted([*(p.text for p in periods), *(m[0] for m in bare)], key=len, reverse=True):
        remainder = remainder.replace(literal, " ")
    if re.search(r"(?:截至|截止)(?:到)?\s*(?=[0-9上本这今昨一二三四五六七八九十])", remainder):
        return None
    if bounds or bare:
        return _month_cutoff_pair(question, today, periods, bounds, bare)
    if not 1 <= len(periods) <= 2:
        return None
    if len(periods) == 2:
        current, reference = _direction(periods, question)
    else:
        current = periods[0]
        reference = prior_period(current, bool(_YOY.search(question)))
    return align_pair(current, reference, question, today)


def align_pair(current, reference, question, today):
    if current.start > today or reference.start > today:
        return None
    # An explicit “上一整周” keeps the reference whole, while actual
    # events in the current period still cannot be later than business today.
    for subject, base, reversed_order in ((current, reference, False), (reference, current, True)):
        if (
            "同期" in question
            and not _WHOLE.search(question)
            and _month_period(base)
            and subject.start.day == 1
            and subject.start < subject.end <= today
            and (subject.start.year, subject.start.month) == (subject.end.year, subject.end.month)
            and subject.end.day < monthrange(subject.start.year, subject.start.month)[1]
        ):
            end = base.start.replace(day=min(subject.end.day, base.end.day))
            if end > today:
                return None
            other = Period(base.text, base.start, end)
            return (other, subject) if reversed_order else (subject, other)
        kind = _kind(subject)
        if subject.start <= today <= subject.end and kind in {"week", "month"} and _kind(base) == kind:
            aligned = base.end
            if not _WHOLE.search(question) and (today < subject.end or re.search(r"至今|截至|同期", question)):
                aligned = min(base.end, base.start + (today - subject.start))
            short = Period(subject.text, subject.start, today)
            old = Period(base.text, base.start, aligned)
            return (old, short) if reversed_order else (short, old)
    return current, reference
