"""Recognize a date change that repeats one previously verified business measure."""

import re

from .calendar_followup import replacement_literal

# The event, unit and every remaining word must be accounted for. A qualifier,
# new grouping, comparison or additional metric is handled by ordinary planning.
_SOURCES = (
    (
        r"实际(?:到的|来的|收的)|实际(?:接|签)收|(?:实际)?(?:接收|收货|到货|签收|来货|实收|实到|收进来|收进|收到了|收到|收了|接到了|接到|接了)",
        {
            "receipt_cages": r"笼卡(?:总数|数量|数目|数)|(?:总)?笼数|(?:多少|几)(?:个)?笼(?:子)?|笼(?:子)?数量|笼(?:子)?",
            "receipt_events": r"接收次数|次数|(?:多少|几)(?:次|趟)|趟数",
            "receipt_animals": r"(?:核实|动物)?只数|(?:多少|几)只|动物数",
        },
    ),
    (r"技术服务(?:费|收费|费用)?", {"service_fees": r"金额|多少钱|多少元|费用"}),
    (r"巡检|巡查", {"inspection_events": r"次数|多少次|几次"}),
    (r"反馈", {"feedback": r"条数|多少条|几条"}),
)
_NEUTRAL = re.compile(
    r"我(?:想|要)问|想知道|想问|继续按|只看|讲的|说的|要的|问的|问|还是|依旧|照旧|仍(?:然|旧)?|同样|照原来|还是按|口径|原先|原来|上次|那个|同一|原|按|"
    r"帮我|麻烦|继续|再|给我|请|想看|看(?:看|一下)?|查(?:查|一下)?|算(?:算|一下|一遍)?|统计|核对|"
    r"这项|那项|同一项|原口径|口径不变|照刚才|照上次|来着|就想|实际|核实|登记(?:的)?|确认|记了|计有|合计|总计|总共|一共|总数|总量|数量|当日|当天|那天|"
    r"的|动物|总|共|有|来|到|了|是|多少|几个|呢|吧|嘛|呀|啊|吗|[，,。！？?!、\s]"
)
_SEPARATOR = re.compile(r"[，,。；;？?]")


def restated_measure(question, periods):
    if len(periods) > 1:
        return None
    # Work from the end so a pause within the leading date clause is harmless.
    for sep in reversed(tuple(_SEPARATOR.finditer(question))):
        tail = question[sep.end() :].strip()
        if not tail or not (literal := replacement_literal(question[: sep.start()], periods)):
            continue
        for event, measures in _SOURCES:
            if not re.search(event, tail):
                continue
            remainder = re.sub(event, "", tail)
            for key, metric in measures.items():
                if re.search(metric, remainder) and not _NEUTRAL.sub("", re.sub(metric, "", remainder)):
                    return literal, key
    return None
