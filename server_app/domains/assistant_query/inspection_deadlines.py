"""Interpret inspection recheck deadlines using their business date and open status."""

import re

from .grounding import calendar_periods

_TOPIC = re.compile(r"巡检|巡查|巡房|异常(?:发现|记录|问题)?|复查")
_DUE = r"(?:复查(?:的)?(?:到期日|截止日|期限|日期|时间|日|期)?|截止(?:日期|时间|日)?|到期(?:日期|日)?|期限|过期)"
_FUTURE = re.compile(
    r"(?:还?没有?|尚未|未)(?:到|过|超)(?:了|了的)?(?:复查日[期]?|复查期[限]?|到期日|截止日|期限|期)|"
    r"(?:还?没有?|尚未|未)(?:逾期|到期|过期|超期)|不(?:含|算|包括|看)已?(?:过期|逾期)|"
    r"从(?:今日|今天)(?:算)?起|(?:今天|今日)(?:开始|起|以后|往后)|接下来|接着|往后|后面|未来|即将|临近|"
    r"下(?:面|一?[轮次批波组个项])|下一个|还来得及|将到期|快到期"
)
_PAST = re.compile(
    r"已?(?:经)?(?:逾期|超期|过期)|过了(?:复查日[期]?|复查期[限]?|到期日|截止日|期限)|"
    r"超过(?:了)?(?:复查日[期]?|复查期[限]?|到期日|截止日|期限)|到期(?:了|未办)"
)
_DATE = r"(?:复查)?(?:到期日|截止日|期限|日期|日子|时间)"
_BLANK = r"(?:还?没(?:有)?|尚未|未|没有|漏)(?:填(?:写)?|登记|记录|设(?:置)?|指定|写|定|给|标|排)?|空(?:着|白)?|缺(?:了|少|失)?|未填报"
_MISSING = re.compile(rf"(?:{_BLANK})[上了的]?{_DATE}|{_DATE}(?:还|是|仍然?|为|一直|都)?(?:{_BLANK})")
_EARLY = re.compile(
    r"最[早先近久]|最靠前|头一(?:天|个|批|组)|第一(?:天|个|批|组)|排在(?:最)?前|首先|谁先|先到期|先截止"
)
_URGENT = re.compile(r"轻重缓急|紧[急迫]|最[急紧]|优先|最早(?:要|该|得|应|需)(?:办|处理|复查)|先(?:处理|办)|先该|该先")
_ROSTER = re.compile(
    r"哪些|哪几|哪[个项条件]|哪一[个项条件]|哪一批|清单|明细|名单|都有谁|谁|同(?:日|天|一天)(?:的|到期的)?(?:也|都|全)?(?:列|算|报|要)|并列|列(?:出来?|一下)|一起到期"
)
_COUNT = re.compile(r"有多少|多少[条项件个]|[几][条项件个]|数量|总数|条数|一共多少|剩多少")
_ENTITIES = re.compile(
    r"房间数|(?:几|多少)(?:个|名|位)?(?:人|房间|负责人|模块|种类|日期)|按.{1,8}(?:分组|分开)|哪天的最多"
)
_PENDING = re.compile(r"(?:尚?(?:待|等|等待)|还要|需要)(?:重新)?复查|等着复查")
_STATUSES = {
    "pending_recheck": _PENDING,
    "resolved": re.compile(r"已(?:经)?(?:结案|关闭|解决)"),
    "in_progress": re.compile(r"处理中|处置中"),
    "pending": re.compile(r"待处理|待处置"),
}
_OPEN = re.compile(r"未(?:结案|解决|关闭)|尚待处理|未办结")
_ID = re.compile(r"(?:异常(?:发现)?(?:记录)?编号|异常\s*ID)\s*[：:#]?\s*([\w.-]{1,64})", re.I)
# Account for output and speech without discarding a name, threshold, status,
# quoted literal, compound filter or other predicate requiring the general DSL.
_WORDS = re.compile(
    r"数据|巡检|巡查|巡房|问题|异常|发现|记录|项目|条目|事项|对象|单子|几项|几条|总共有|共计|"
    r"截至|一个也别漏|一并|一块|一同|各自|分别|排到|排在|排上|排期|排序|先后|都要|一组|这一组|这一批|"
    r"同一天|同一日|同日|同天|一样|相同|第一组|并列|那一天|那天|哪一天|哪天|哪日|几月几日|几号|什么时候|"
    r"截止|期限|复查|日期|日子|日期|时间|到期|过期|登记|哪条|排第几|给出|告诉我|多不多|"
    r"帮忙|帮我|麻烦|请问|请|看下|看一眼|看一下|看看|想知道|想看|算一下|查一下|查查|整理一下|统计|"
    r"列出来|列出|列一下|列上|列给我|报给我|列一列|说说|顺便|对一下|还有|下一批|这些|那些|里面|现在|目前|当前|"
    r"有无|是否|到底|各有|一共有|一共|总共|总计|全都|所有|全部|相关|多少|几个|几件|几项|几条|合计|是哪些|"
    r"有没有|已经|同到期|涉及|分别有|顺带|漏下|排在一起|排一起|一起|处理|出来|哪一天|一天|一批|那批|去|剩|还|全|也|都|及|和|与|哪|个|项|条|件|要|的|日|得|该|需|了|中|里|把|有|是|在|吗|呢|吧|啊|呀|"
    r"[？！?。，,！!：:、；;\s]"
)


def recheck_count(question):
    text = re.sub(r"哪几(?:条|项|件|个)", "", question)
    return bool(_COUNT.search(text) and not _ENTITIES.search(question))


def recheck_roster(question):
    return bool(_ROSTER.search(question))


def recheck_mode(question):
    if re.search(r"最晚|最迟|最后|最严重|评分|第[二三四五六七八九0-9]|谁先谁后", question):
        return None
    future = bool(_FUTURE.search(question))
    # Parsing negated predicates first keeps 未过期 and 已过期 in different buckets.
    rest = _FUTURE.sub("", question)
    past = bool(_PAST.search(rest))
    missing = bool(_MISSING.search(question))
    if sum((future, past, missing)) >= 2 or _URGENT.search(question) and not (future or past or missing):
        return "priority"
    if missing:
        return "undated"
    if future:
        if _EARLY.search(question) or re.search(r"下一?[轮次批波组个项]|几号|哪天|哪一日|哪一天", question):
            return "upcoming"
        return "future" if recheck_count(question) or recheck_roster(question) else None
    if past:
        return "oldestPast" if _EARLY.search(question) or "最久" in question else "overdue"
    if _EARLY.search(question) and re.search(_DUE, question):
        return "earliest"
    return None


def inspection_plan(question, today, room_name=None):
    if not _TOPIC.search(question) or _ENTITIES.search(question):
        return None
    mode = recheck_mode(question)
    if not mode and not recheck_count(question):
        return None
    text = question
    if room_name:
        text = (
            text.replace(room_name, "").replace("饲养间", "").replace("房间", "").replace("号房", "").replace("房", "")
        )
    periods = calendar_periods(text, today)
    if len(periods) > 1:
        return None
    for period in periods:
        text = text.replace(period.text, "")
    filters = []
    if found := _ID.search(text):
        identity = found[1]
        if not identity.isascii():
            return None
        filters.append({"field": "id", "op": "eq", "value": identity})
        text = text[: found.start()] + text[found.end() :]
    if _OPEN.search(text):
        filters.append({"field": "status", "op": "in", "value": ["pending", "in_progress", "pending_recheck"]})
        text = _OPEN.sub("", text)
    for status, pattern in _STATUSES.items():
        if pattern.search(text):
            filters.append({"field": "status", "op": "eq", "value": status})
            text = pattern.sub("", text)
    if len([f for f in filters if f["field"] == "status"]) > 1:
        return None
    text = text.replace("有没有", "")
    for pattern in (_FUTURE, _MISSING, _PAST, _EARLY, _URGENT, _ROSTER, _COUNT, _TOPIC):
        text = pattern.sub("", text)
    if _WORDS.sub("", text):
        return None
    return {"queries": [{"dataset": "inspection_findings", "filters": filters}]}
