"""Validate dates used to read saved animal balances."""

import re
from datetime import date

from .model import QueryError

_ISO = re.compile(r"[0-9]{4}-[0-9]{2}(?:-[0-9]{2})?")
_DATE = re.compile(
    r"(?<![0-9])(?:(?P<year>[0-9]{4})\s*年\s*|(?P<relative>今年|去年)\s*)?"
    r"(?P<month>[0-9]{1,2})\s*月(?!龄)(?:\s*(?P<day>[0-9]{1,2})\s*[日号]|份)?"
    r"|(?<![0-9A-Za-z._-])(?P<iso>[0-9]{4}-[0-9]{2}(?:-[0-9]{2})?)(?![0-9A-Za-z._-])"
)
_DAY = re.compile(r"([0-9]{1,2})\s*[日号]")
_PERIOD_WORD = re.compile(r"年|月|日|号|周|季度|昨|天")


def read_ledger_period(value, today):
    if not isinstance(value, str) or not _ISO.fullmatch(value):
        raise QueryError("请使用有效的台账月份或日期")
    try:
        day = date.fromisoformat(value if len(value) == 10 else value + "-01")
    except ValueError as exc:
        raise QueryError("请核对要查询的日期") from exc
    if day > today:
        raise QueryError("请选择今天或更早的日期查询在养结余")
    return value


def explicit_ledger_period(text, today, previous=None, *, reply=False):
    if reply:
        text = text.strip().rstrip("。？！?!").strip()
        text = re.sub(r"^(?:那(?:就)?\s*)?(?:(?:改为|只看|只查|查|看|按)\s*)?", "", text)
        text = re.sub(r"\s*(?:(?:当天|当日|为准)\s*)?(?:的|吧|呢)?$", "", text).strip()
        if previous and (day := _DAY.fullmatch(text)):
            return read_ledger_period(f"{previous[:7]}-{int(day[1]):02d}", today)
        match = _DATE.fullmatch(text)
    else:
        matches = list(_DATE.finditer(text))
        if len(matches) > 1:
            raise QueryError("请指定一张台账月份或一天的结余日期")
        match = next(iter(matches), None)
    if match is None:
        return None
    if match["iso"]:
        return read_ledger_period(match["iso"], today)
    year = int(match["year"]) if match["year"] else int(previous[:4]) if previous else today.year
    if match["relative"]:
        year = today.year - (match["relative"] == "去年")
    month = f"{year:04d}-{int(match['month']):02d}"
    value = f"{month}-{int(match['day']):02d}" if match["day"] else month
    return read_ledger_period(value, today)


def planned_ledger_period(value, question, today, previous=None):
    if not isinstance(value, dict) or value.keys() != {"text", "date"}:
        raise QueryError("模型返回的台账日期格式无效")
    text = value["text"]
    if (
        not isinstance(text, str)
        or not text
        or len(text) > 100
        or text not in question
        or not (_PERIOD_WORD.search(text) or _ISO.fullmatch(text))
    ):
        raise QueryError("请确认要查看的台账日期")
    explicit = explicit_ledger_period(text, today, previous, reply=True)
    return explicit or read_ledger_period(value["date"], today)
