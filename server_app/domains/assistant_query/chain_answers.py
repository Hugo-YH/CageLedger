"""Match factual questions to registered event grains and concrete columns."""

import re

_COUNT = re.compile(
    r"(?:共|总计|合计|累计|总的|总)?(?:多少|几)(?:次|轮|回|趟|个|条|份|项|笔|张)|次数|总数|份数|数量|一共(?:是|有)?多少|合计(?:是|有)?多少"
)
_PERSON = re.compile(
    r"谁|哪位|何人|什么人|操作人|经办人|记录人|登记人|出具人|签发人|处理人|处置人|负责人|登记的是哪|签字人|提交人|结案人"
)
_DATE = re.compile(
    r"日期|时间|哪(?:一)?[天日]|几[号日]|何时|什么时候|啥时候|何日|什么日子|哪个日子|实际[进入住]房日|实际进驻日|实际入驻日"
)
_NUMBER = re.compile(r"编号|单号|报告号|文号|号码|记录号|编号是啥|记录\s*ID", re.I)
_TEST = re.compile(r"检测|检验|复检|复测|重测|重检|初检|初测|送检|复验|测了|测过|检了|检过")
_REPORT = re.compile(r"报告|报吿|出单")
_EVENT_TYPES = {
    "action_updated": (r"处置|处理|更新|跟进", "处置更新"),
    "resolved": (r"结案|关单|关闭|销项", "结案"),
    "photo_added": (r"照片|拍照|补图", "添加照片"),
    "created": (r"新建|创建|上报|发现|建档|初次登记|异常登记|登记异常", "异常登记"),
}


def _focus(source, unit, fields, *, count=False, **filters):
    return {"source": source, "unit": unit, "fields": fields, "count": count, **filters}


def _event_focus(text, on_date, person, count):
    fields = []
    event_context = re.search(r"事件|这次|那次|当时|操作|录入|留档|更新|复查登记|结案|关闭|上报|创建|建档|照片", text)
    if re.search(r"负责|指派", text) and not event_context:
        return _focus("inspection_findings", "项异常", [("responsible", "登记的处置负责人")])
    if "复查" in text and on_date and not re.search("留档|事件|记录人|操作人|实际复查", text):
        return _focus("inspection_findings", "项异常", [("nextDate", "应复查日")])
    if "复查" in text and (person or on_date) and not re.search("结案|复查安排|待复查", text):
        # A scheduled date or an unrelated action_updated cannot establish who
        # performed a recheck. Match only event types that explicitly record one.
        fields = []
        if person:
            fields.append(("actor", "复查留档记录人"))
        if on_date:
            fields.append(("actualDate", "实际复查留档时间"))
        return _focus(
            "inspection_finding_events",
            "条复查留档",
            fields,
            count=count,
            events=["recheck", "rechecked", "recheck_completed", "复查"],
        )
    matches = {key: label for key, (pattern, label) in _EVENT_TYPES.items() if re.search(pattern, text)}
    # “异常处置的结案留档” designates the close event. Explicitly coordinated
    # actions permit multiple event types, whose labels stay attached to each row.
    if len(matches) > 1 and not re.search(r"以及|分别|和|、|与", text):
        if "resolved" in matches:
            matches = {"resolved": matches["resolved"]}
        elif "photo_added" in matches:
            matches = {"photo_added": matches["photo_added"]}
    if not matches and re.search(r"登记|录入", text):
        matches = {"created": "异常登记"}
    kind = next(iter(matches.values())) if len(matches) == 1 else "事件"
    if person:
        fields.append(("actor", kind + "记录人"))
    if on_date:
        fields.append(("actualDate", kind + "时间"))
    if re.search("内容|说明|写了什么|结论|备注|做了什么", text):
        fields.append(("note", kind + "说明"))
    if _NUMBER.search(text):
        fields.append(("recordId", kind + "记录编号"))
    if not fields and not count:
        return None
    return _focus("inspection_finding_events", "条" + kind + "留档", fields, count=count, events=list(matches))


def _quarantine_focus(text, on_date, person, number, count):
    wants_test = _TEST.search(text)
    wants_report = _REPORT.search(text)
    # In a single clause the named quantity matters, e.g. “检测出了几份报告”.
    report_count = (
        count and wants_report and (re.search("几份|多少份|几张|多少张|报告(?:总数|份数|数量)", text) or not wants_test)
    )
    test_count = count and wants_test and not report_count
    goals = []
    if wants_report:
        fields = []
        if number and not re.search("检测(?:记录)?编号", text):
            fields.append(("number", "正式报告编号"))
        if on_date and (not wants_test or re.search("出具|出报告|报告(?:的)?日期|报告(?:的)?时间|签发", text)):
            fields.append(("actualDate", "报告出具日"))
        if person:
            fields.append(("issuedBy", "报告出具人"))
        if re.search(r"第几版|哪个版本|版本号|版本编号", text):
            fields.append(("version", "报告版本"))
        if fields or report_count:
            goals.append(_focus("quarantine_reports", "份正式报告版本", fields, count=bool(report_count)))
    if wants_test:
        fields = []
        if number and (not wants_report or re.search("检测(?:记录)?编号", text)):
            fields.append(("recordId", "检测记录编号"))
        if on_date and ("采样" in text):
            fields.append(("nextDate", "采样日"))
        elif on_date and (not wants_report or re.search("检测(?:的)?日期|检测(?:的)?时间", text)):
            fields.append(("actualDate", "检测日"))
        if re.search("方法|用的什么|用了什么|检测类别", text):
            fields.append(("method", "检测类别"))
        only_retests = bool(
            re.search(r"(?:只|仅)(?:看|算|计|统计)?(?:复检|复测)|(?:复检|复测)(?:了)?(?:多少|几)次", text)
        ) and not re.search(r"含|一起|包括|加上|算上", text)
        if fields or test_count:
            goals.append(
                _focus(
                    "quarantine_tests",
                    "次留档复检" if only_retests else "次留档检测（含复检）",
                    fields,
                    count=bool(test_count),
                    retestsOnly=only_retests,
                )
            )
    return goals


# Task statuses follow the cage drawer and the reserve/move transitions.
_PLACEMENT_STATE = {
    "pending": (
        "待分配",
        r"(?<![A-Za-z])pending(?![A-Za-z])|(?:待|等待|等着|未|没有|还没|尚未|没)(?:有)?(?:分配|预留|安排笼位|分到笼位)|笼位还没分",
    ),
    "reserved": (
        "已预留",
        r"(?<![A-Za-z])reserved(?![A-Za-z])|(?:已(?:经)?|成功)(?:预留|分配|安排笼位|分到笼位)|(?:预留|分配)(?:了|完)(?:笼位)?",
    ),
    "active": (
        "已入房",
        r"(?<![A-Za-z])active(?![A-Za-z])|(?:已(?:经)?(?:实际|正式)?(?:进房|入房|入驻|进驻|入住|住进|搬进)|(?:已经)?(?:搬进|住进|进房|入房|入驻|进驻)(?:了|过))",
    ),
    "cancelled": ("已取消", r"(?<![A-Za-z])cancelled(?![A-Za-z])|已(?:经)?取消"),
}


def placement_states(text):
    return [(code, label) for code, (label, pattern) in _PLACEMENT_STATE.items() if re.search(pattern, text, re.I)]


_SCHEDULED = r"原定|原订|预定|预订|预安排|计划|打算|预计|拟定|本来|原先|原本|预排|定在|安排"
_OCCURRED = r"实际(?:上)?|真正|事实上"
_MOVE = r"(?:进房|入房|入驻|进驻|入住|搬进(?:去)?|住进(?:去)?)"
_NEGATED_DATE = re.compile(
    r"(?:不要|不用|别|不问|不查|不是|忽略|不看)(?:看|问|查|按|的是)?(?:原定|预定|计划|安排|实际)(?:"
    + _MOVE
    + r")?(?:的)?(?:日期|时间|日)?"
)
_PLAN_FIELD = ("nextDate", "计划入房日")
_ACTUAL_FIELD = ("actualDate", "实际入房日")


def without_excluded_date(text):
    """Remove an explicit rejected date field without relaxing restrictions on other qualifiers."""
    return _NEGATED_DATE.sub(" ", text)


def _placement_dates(text):
    requested = without_excluded_date(text)
    # A lifecycle qualifier can describe the subject of a *planned* date question.
    # Keep “已经实际入房的任务” as a state filter, not a request for the actual date.
    requested = re.sub(
        r"(?:已(?:经)?|已确认)(?:实际|正式)?" + _MOVE + r"(?:了|过)?的(?:这些|那些|这条|这项)?(?:任务|记录|动物)?",
        "",
        requested,
    )
    planned = bool(re.search(_SCHEDULED, requested))
    actual = bool(re.search(_OCCURRED, requested))
    asks_date = _DATE.search(text) or re.search(_MOVE + r"日", text)
    if not asks_date and not re.search(r"(?:原定|预定|计划|实际)(?:的)?(?:呢|那项|那个)[？?。！! ]*$", requested):
        return []
    if planned and not actual:
        return [_PLAN_FIELD]
    if actual and not planned:
        return [_ACTUAL_FIELD]
    rejected = [match.group() for match in _NEGATED_DATE.finditer(text)]
    if rejected and not planned and not actual:
        fields = []
        if not any(re.search(_SCHEDULED, clause) for clause in rejected):
            fields.append(_PLAN_FIELD)
        if not any(re.search(_OCCURRED, clause) for clause in rejected):
            fields.append(_ACTUAL_FIELD)
        return fields
    if not planned and re.search(r"进的房|入的房|" + _MOVE + r"(?:了|过|的)(?:[？?。！! ]|$)|已(?:经)?" + _MOVE, text):
        return [_ACTUAL_FIELD]
    # A bare “进驻日期” can refer to either registered field. Give both with their labels.
    return [_PLAN_FIELD, _ACTUAL_FIELD]


def question_focus(question, chain, identifier):
    # The identifier in “编号 Q-33 做了几次检测” identifies the subject;
    # it does not request the test record numbers.
    text = question
    if identifier:
        text = re.sub(r"(?:批次号|批号|记录编号|异常编号|编号|ID)?\s*" + re.escape(identifier), "", text, flags=re.I)
    on_date, person = bool(_DATE.search(text)), bool(_PERSON.search(text))
    number, count = bool(_NUMBER.search(text)), bool(_COUNT.search(text))
    if chain == "quarantine_reports":
        return _quarantine_focus(text, on_date, person, number, count)
    if chain == "inspection_actions":
        event = _event_focus(text, on_date, person, count)
        return [event] if event else []
    if chain == "receipt_placement":
        fields = _placement_dates(text)
        if number and "笼卡" in text:
            fields.append(("animalRecordId", "笼卡编号"))
        elif number:
            fields.append(("receiptId", "接收明细编号") if "接收明细" in text else ("recordId", "进驻任务编号"))
        states = placement_states(text)
        if states:
            if re.search(r"哪些|哪几|列出|列一下", text) and not fields:
                fields = [("recordId", "进驻任务编号")]
            return [
                _focus(
                    "placement_tasks",
                    "项" + label + "的进驻任务",
                    fields,
                    count=count or not fields,
                    placementState=code,
                    label=label,
                )
                for code, label in states
            ]
        return [_focus("placement_tasks", "项进驻任务", fields, count=count)] if fields or count else []
    return []


def direct_answer(goal, page, total):
    """Full-cohort counts remain authoritative even if the displayed examples span one page."""
    fields = goal["fields"]
    if not total:
        return f"查到 0 {goal['unit']}。" + (
            "该范围没有可核对的" + "、".join(label for _, label in fields) + "。" if fields else ""
        )
    answer = f"共有 {total} {goal['unit']}。" if goal["count"] else ""
    if not fields:
        return answer
    rows = page["rows"] if page else []
    entries = []
    for row in rows:
        values = "，".join(
            label + "为" + (str(row[key]) if row.get(key) not in (None, "") else "未登记") for key, label in fields
        )
        if (len(rows) > 1 or total > 1) and values:
            values = f"{row['recordId']}（{row['stage']}）" + values
        entries.append(values)
    return (
        answer
        + ("以下为前 " + str(min(5, len(entries))) + " 条，" if total > 5 else "")
        + "；".join(entries[:5])
        + "。"
    )
