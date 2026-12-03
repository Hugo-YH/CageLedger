"""Recognize an isolated replacement period without consuming new filters or units."""

import re

BARE_DAY = r"[0-9一二两三四五六七八九十]{1,3}[日号]"
_PREFIX = re.compile(
    r"(?:(?:那(?:么)?|如果|要不|麻烦(?:你)?|请(?:问)?|帮我|再|还是|只|仅|"
    r"其他条件(?:照旧|不变)|按(?:刚才|之前|原来)(?:的)?(?:统计)?口径|"
    r"把|统计日(?:期)?|查询日期|时间(?:范围)?|日期|"
    r"换(?:个(?:日期|日子)(?:到|成|看)?|成|到|为|看|查)?|改(?:成|到|为|看|查)|挪到|切到|查询|查看|查|看|算|要|留|"
    r"我(?:指|问|想说|说)(?:的)?是|[，,\s])*)"
)
_SUFFIX = re.compile(
    r"(?:(?:当天|的|呢|吧|啊|呀|嘛|怎么样|如何|也|再|帮我|给我|"
    r"其他条件(?:照旧|不变)|按(?:刚才|之前|原来)(?:的)?(?:统计)?口径|"
    r"看看|查查|算算|(?:看|查|核对|统计|算)(?:一遍|一下|一次|下)|来一个|[，,？?。！!\s])*)"
)


_NUMBERS = {key: i for i, key in enumerate("零一二三四五六七八九")}


def day_number(text):
    if text.isascii():
        return int(text)
    text = text.replace("两", "二")
    if text in _NUMBERS:
        return _NUMBERS[text]
    parts = text.split("十")
    if len(parts) == 2 and all(not part or part in _NUMBERS for part in parts):
        return 10 * _NUMBERS.get(parts[0], 1) + _NUMBERS.get(parts[1], 0)
    raise ValueError("invalid calendar number")


def replacement_literal(question, periods=()):
    if len(periods) > 1:
        return None
    text = question.strip()
    term = re.escape(periods[0].text) if periods else BARE_DAY
    match = re.fullmatch(rf"{_PREFIX.pattern}(?P<term>{term}){_SUFFIX.pattern}", text)
    if not match and not periods:
        # An explicit correction of a day number still needs a verified month.
        match = re.fullmatch(rf"不是\s*{BARE_DAY}\s*[，,]\s*(?:而是|是)\s*(?P<term>{BARE_DAY}){_SUFFIX.pattern}", text)
    return match["term"] if match else None
