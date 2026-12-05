"""Produce bounded counts, rosters and deadline answers from one verified record scope."""

import re
from dataclasses import dataclass
from datetime import timedelta

from .answer_shape import AnswerShape, PlanMismatch, QueryShapes, _canonical, account_flags, resolve_output_shapes
from .business_routes import counts_quantity_sheets
from .feedback_records import wants_feedback_count, wants_feedback_titles
from .grounding import calendar_periods
from .inspection_deadlines import inspection_plan, recheck_count, recheck_mode, recheck_roster
from .intent import business_today
from .query import DATASETS
from .query_continuity import _authorized_scopes

# Correct only business expressions in ordinary prose. Keep names, codes, dates,
# amounts, quoted strings and user-specified filter literals as originally supplied.
_SPELLING = {
    "饲仰间": "饲养间",
    "饲养废": "饲养费",
    "检役批次": "检疫批次",
    "复察期限": "复查期限",
    "复查到其": "复查到期",
    "技木服务费": "技术服务费",
    "技朮服务费": "技术服务费",
    "笼味图": "笼位图",
}
_LITERAL = re.compile(
    r"""[「『“"'‘《][^」』”"'’》\n]*[」』”"'’》]|[A-Za-z0-9]+[-_./][A-Za-z0-9\u3400-\u9fff_./-]+"""
    r"|(?:编号|批号|单号|房号|姓名|名称|负责人|叫做|名为|等于|包含)(?:为|是|叫|叫作)?\s*[^\s，,。？?；;]{1,40}"
)


def spoken_question(question):
    parts, pos = [], 0
    for match in _LITERAL.finditer(question):
        parts += [_correct(question[pos : match.start()]), match[0]]
        pos = match.end()
    return "".join([*parts, _correct(question[pos:])])


def _correct(text):
    for typo, word in _SPELLING.items():
        text = text.replace(typo, word)
    return text


# A "几" in "哪几个" selects entities, not a separate numeric answer. "多少只/笼"
# are inventory measures whose authoritative grain differs from counting records.
_CARDINAL = re.compile(
    r"(?<![哪这那前后第十])(?:有?多少|有?几)\s*(?:个|位|人|名|间|家|项|条|笔|张|份|批(?:次)?|台|次)"
    r"(?!月|星期|礼拜|小时|钟头|季度|天|年度|工作日)|(?:一共|合计|总共)?(?:多少人|总数|条数)"
)
_ROSTER = re.compile(
    r"哪(?:些|几[个项间位名条笔张份批]?|一?[个项间位名条笔张份批])|都有谁|分别是谁|是谁|名单|清单|明细|各自叫|叫什么|列(?:出|一下).{0,12}(?:编号|名字|姓名|单号|批号|名称)"
)
_NONROWS = re.compile(
    r"多少(?:个)?(?:笼子|笼位日|动物|小时|星期|月|年)|几(?:个)?(?:笼子|小时|星期|月|年)|几[只笼]|多少[只笼]|去重|不同(?:的|种)|不重复|每个|按.{1,8}分组"
)
_PRIORITY = re.compile(
    r"最[急紧]|(?:优先|先)(?:要|需|该|应|得)?(?:处理|复查|办)|最早(?:要|需|该|应|得)?(?:处理|办)|迫在眉睫|急着"
)
_PAST_DUE = re.compile(r"逾期|超期|超时|已(?:经)?过期|过(?:了)?(?:截止|期限)|超过.{0,5}(?:期限|截止)|过期(?:的|了|没)")
_NEXT_DUE = re.compile(
    r"接下来|下一(?:个|批|次|项)|即将|临近|临期|快(?:要|到期)|还没(?:有)?(?:到期|过期)|最近.{0,6}(?:到期|截止)"
)
_EARLIEST = re.compile(r"最早|最先|第一(?:个|项|批).{0,6}(?:到期|到点)|头一个|最靠前")
_DEADLINE = re.compile(r"期限|到期|截止|有效期|复查|计划(?:进驻|入房|进房|入驻)")
_MISSING_DUE = re.compile(
    r"(?:还?(?:没(?:有)?|未)(?:填(?:写)?|登记|设(?:置)?|写|定|给出)?|缺少|缺失|无)(?:复查|计划|具体)?(?:日期|期限|时间|到期日|计划入房日)"
    r"|(?:复查日期|复查期限|到期日|截止日|计划入房日|有效期)(?:是空的|为空|缺失|没填|未填|未登记)"
)
_DEADLINES = {
    "inspection_findings": ("recheckDueDate", "复查期限"),
    "iacuc_projects": ("projectEndDate", "伦理有效期"),
    "placement_tasks": ("plannedMoveInDate", "计划入房日"),
}
_IDENTITIES = {
    "feedback": ("title",),
    "inspection_findings": ("id",),
    "iacuc_projects": ("iacuc", "project"),
    "placement_tasks": ("id",),
}


@dataclass(frozen=True)
class Readout:
    scope: dict
    parts: tuple
    identifiers: tuple
    field: str = ""
    date_label: str = ""
    today: str = ""
    window: tuple = ()


def _roster(question):
    return _ROSTER.search(re.sub(r"哪(?:一)?个(?:具体)?(?:日期|时间|日子|月份)", "", question))


_EVENT_NOUNS = {
    "quarantine_tests": r"检测|复测|复检|检验|化验|采样",
    "quarantine_reports": r"正式报告|检疫报告|报告版本",
    "inspection_finding_events": r"操作记录|处置记录|复查记录|留档事件",
    "intake_receipts": r"实际接收|收货|接收记录|签收",
}

_ENCOUNTER_PEOPLE = re.compile(
    r"遇到人数|(?:多少|几)(?:个)?受影响的?账号|"
    r"(?:多少|几)(?:个)?(?:人|位|名|账号).{0,20}(?:也遇到|碰上同样|碰到同样|遇到同样)|"
    r"(?:我也遇到|碰上同样|碰到同样|遇到同样).{0,20}(?:多少|几)(?:个)?(?:人|位|名|账号)"
)
_FEEDBACK_ID_FIELDS = {"id", "feedback.id", "feedback.number"}


def _asks_event_count(question, source):
    noun = _EVENT_NOUNS.get(source)
    if not noun or not re.search(noun, question):
        return False
    return bool(re.search(r"几(?:轮|回|趟)|多少(?:轮|回|趟)|总次数|次数|做过多少(?:遍|次)|一共几遍", question))


def _is_count(question, source):
    if source == "feedback_encounters" and _ENCOUNTER_PEOPLE.search(question):
        return False
    count_ellipsis = re.search(
        r"(?:尚|还)?有多少(?:没|待|未|已|停用|启用|逾期)|(?:记录|任务|项目|账号|人员|条目)(?:的)?(?:数量|数目)",
        question,
    )
    if not (
        _CARDINAL.search(question)
        or count_ellipsis
        or _asks_event_count(question, source)
        or source == "feedback"
        and wants_feedback_count(question)
    ) or _NONROWS.search(question):
        return False
    if source == "iacuc_projects" and not re.search(r"记录|导入|几行|多少行|几条|多少条", question):
        # More than one import row can have the same IACUC number.
        return False
    # A named attribute can be shared by several entities. A headcount cannot
    # establish the number of departments or species in a directory.
    if any(
        re.search(r"(?:多少|几)(?:个|种|项|位|名)?" + re.escape(f.label), question)
        for key, f in DATASETS[source].fields.items()
        if key not in DATASETS[source].key and len(f.label) >= 2 and f.label not in DATASETS[source].grain
    ):
        return False
    # Counting issues discovered in scans, cards on a receipt, etc., is a sum of
    # children, not a count of lines in the source table.
    if any(
        name.endswith("Count")
        and len(noun := f.label.removesuffix("数量").removesuffix("数")) >= 2
        and noun in question
        for name, f in DATASETS[source].fields.items()
    ):
        return False
    return True


def _deadline_mode(question, source):
    if source not in _DEADLINES or re.search(
        r"最[晚迟]|最后|严重(?:性|程度)|等级|评分|第[二三四五六七八九0-9]", question
    ):
        return None
    if source == "inspection_findings" and (mode := recheck_mode(question)):
        return mode
    if _PRIORITY.search(question) or (_PAST_DUE.search(question) and _NEXT_DUE.search(question)):
        return "priority"
    if _PAST_DUE.search(question):
        return "overdue"
    if _NEXT_DUE.search(question) and (
        _EARLIEST.search(question) or re.search(r"哪天|几号|哪个日期|最近|下一(?:次|个|批|项)", question)
    ):
        return "upcoming"
    if (_EARLIEST.search(question) or re.search(r"谁先|哪.{1,5}先(?:到期|截止|复查)", question)) and _DEADLINE.search(
        question
    ):
        return "earliest"
    if _MISSING_DUE.search(question) and (
        _DEADLINE.search(question) or source == "inspection_findings" and "异常" in question
    ):
        return "undated"
    return None


# Only consume a question locally if the entire text is accounted for. Other
# conditions (room names, project IDs, particular people, ranges) go to the planner.
_TERMS = {
    "inspection_findings": (
        r"巡检异常|巡查异常|巡查|巡检|异常|复查",
        r"待复查|等复查|等待复查|还要复查|需要复查",
        ("status", "eq", "pending_recheck"),
    ),
    "iacuc_projects": (r"伦理(?:项目|批件|审批)?|IACUC", None, None),
    "placement_tasks": (
        r"进驻任务|入房任务|入驻任务|进房任务|进驻|入房",
        r"待(?:进驻|入驻|入房)|等(?:进驻|入房)",
        ("status", "in", ["pending", "reserved"]),
    ),
}
_NEUTRAL = re.compile(
    r"请(?:问)?|帮我|麻烦|查查|查一下|看看|核对|数数|统计|列出|列一下|告诉我|剩下|现在|目前|"
    r"全部|所有|当前|逾期|超期|临期|下一个|下一次|接下来|即将|还有|有没有|想知道|分别|日期|日子|日历|有效期|到期|截止|复查|计划|处理|任务|记录|项目|"
    r"哪天|哪日|几号|什么时候|什么时间|为啥|需要|一共|总共有|总共|先办|最急|最先|先|"
    r"给我|得|是|在|的|有|和|及|了|呢|吗|啊|吧|都|共|么|[？?。，,！!、:：\s]"
)


def direct_readout(question, catalog, today, *, room_name=None):
    visible = {item["id"] for item in catalog["datasets"]}
    if "inspection_findings" in visible and (inspection := inspection_plan(question, today, room_name)):
        return inspection
    sources = [
        name for name, (pattern, _, _) in _TERMS.items() if name in visible and re.search(pattern, question, re.I)
    ]
    if len(sources) != 1:
        return None
    source = sources[0]
    if not (_deadline_mode(question, source) or _is_count(question, source)):
        return None
    pattern, pending, condition = _TERMS[source]
    if source == "inspection_findings" and re.search(r"复查了|复查过|做过|已(?:经)?复查|处置记录|处置经过", question):
        return None
    text = question
    filters = []
    if pending and re.search(pending, text):
        text = re.sub(pending, "", text)
        filters.append(dict(zip(("field", "op", "value"), condition, strict=True)))
    # Never consume a free-form clause between a verb and an output field: it
    # may include a person's name, a project, an explicit sorting or a qualifier.
    safe_roster = re.compile(r"哪些|哪几[个项条批间]?|哪个|有谁|名单|明细")
    local_action = re.compile(
        r"最急|最紧急|优先处理|最早|最先|最靠前|先处理|复查期限|计划进驻|计划入房|有效期|到期日|截止日"
    )
    for regex in (_MISSING_DUE, local_action, _CARDINAL, safe_roster, _DEADLINE):
        text = regex.sub("", text)
    if _NEUTRAL.sub("", re.sub(pattern, "", text, flags=re.I)):
        return None
    return {"queries": [{"dataset": source, **({"filters": filters} if filters else {})}]}


def _identifiers(source, projection):
    spec = DATASETS[source]
    display_keys = {"name", "displayName", "code", "iacuc", "documentNumber", "batchNo", "animalRecordId"}
    if source == "feedback":
        return list(dict.fromkeys(["title", *projection]))
    if any(p in spec.key or p in display_keys for p in projection):
        return list(projection)
    preferred = (
        _IDENTITIES.get(source)
        or tuple(k for k in ("displayName", "name", "batchNo", "documentNumber", "code", "iacuc") if k in spec.fields)[
            :1
        ]
        or spec.key
    )
    return list(dict.fromkeys([*preferred, *projection]))


_ELLIPSIS = re.compile(
    r"(?:那(?:么)?|这些(?:里面)?|其中|它们|他们)?(?:具体|到底)?(?:都)?"
    r"(?:(?P<which>有?是?哪(?:些|几[个项条间批名位张份]|个)|分别是谁|都有谁|(?:列出|列一下|看看)(?:名单|明细))|"
    r"(?P<count>(?:一共|总共|合计)?有?(?:多少|几)(?:个|条|项|间|人|名|位|批|次))|"
    r"(?P<due>(?:已经?|早已)?(?:逾期|过期|超期)|(?:接下来|即将|下一个)(?:最早)?(?:到期|截止)|"
    r"(?:最急|最紧急|(?:最早|优先|先)(?:要|需|该|应|得)?(?:处理|办|复查)))"
    r"(?:的)?(?:是|有)?(?:哪(?:些|几[个项条间批]|个)|几(?:个|项|条)|多少(?:个|项|条)|谁)?)"
    r"(?:呢|啊|呀|吧|么)?[？?。！!]*"
)


def local_readout_follow_up(actor, dialogue, question, *, room_id=None, database_path=None):
    """Resolve an elliptical request only against the caller's authenticated row scope."""
    match = _ELLIPSIS.fullmatch(question.strip())
    if not dialogue or not dialogue.get("queryToken"):
        return None
    refinement = None
    if recheck_mode(question):
        subject = re.sub(r"^(?:那(?:么)?|其中|这些(?:里面)?|他们|它们|刚才那组|再看)", "", question)
        refinement = inspection_plan("巡检异常" + subject, business_today())
    if not match and not refinement:
        return None
    scopes, catalog = _authorized_scopes(actor, dialogue, room_id, database_path)

    def clarify(message):
        return {"clarification": message, "continuesPrevious": True}

    if refinement and not match and not all(s["dataset"] == "inspection_findings" for s in scopes):
        return None
    if len({s["dataset"] for s in scopes}) != 1:
        return clarify("上轮查了多个来源，这次要看哪一项的记录？")
    scope = scopes[0]
    if any(s.get(k, []) != scope.get(k, []) for s in scopes for k in ("filters", "whereRelated")):
        return clarify("上轮分别核对了几组条件，这次要看哪一组？")
    source = scope["dataset"]
    if any(s.get("groupBy") for s in scopes):
        return clarify("要看上轮的分组名称，还是某一组下的明细记录？")
    if any(
        m["op"] != "count" or m.get("field") not in (None, *catalog[source].key)
        for s in scopes
        for m in s.get("metrics", ())
    ):
        return clarify("要核对上轮统计值的来源明细，还是另算记录条数？")
    bounded = any(s.get("extreme") or s.get("orderBy") and s.get("limit") for s in scopes)
    if source == "inspection_findings" and refinement and not bounded:
        return {"continuesPrevious": True, **refinement}
    if not match:
        return None
    if bounded:
        if len(scopes) == 1 and match["which"] and scope.get("select"):
            query = {k: scope[k] for k in ("dataset", "select", "extreme", "orderBy", "limit") if k in scope}
            return {"continuesPrevious": True, "queries": [query]}
        return clarify("要看上轮排名或并列的记录，还是按原筛选条件查看全部记录？")
    if match["due"] and source not in _DEADLINES:
        return clarify("要按这个来源中的哪个日期判断处理顺序？")
    readout = scope.get("_deadlineReadout")
    query = {"dataset": source}
    if readout:
        mode, day = readout
        field = _DEADLINES[source][0]
        if mode == "priority" and not match["due"]:
            return clarify("要看已经逾期的记录，还是接下来最早到期的记录？")
        if mode in {"upcoming", "earliest", "oldestPast"}:
            if not (match["which"] or match["count"]):
                return clarify("要核对最早日期并列的记录，还是按原范围重新统计？")
            query["extreme"] = {"field": field, "op": "min"}
        if mode == "future":
            query["orderBy"] = [{"field": field, "direction": "asc"}] if match["which"] else []
        if mode == "undated":
            bound = {"field": field, "op": "isNull"}
        elif mode in {"overdue", "oldestPast", "upcoming", "future"}:
            bound = {"field": field, "op": "lt" if mode in {"overdue", "oldestPast"} else "gte", "value": day}
        else:
            bound = None
        if bound and bound not in scope.get("filters", ()):
            query["filters"] = [*scope.get("filters", ()), bound]
    if match["count"] and query.get("extreme"):
        query["select"] = [*DATASETS[source].key, query["extreme"]["field"]]
        query["limit"] = 1
    elif match["count"]:
        query["metrics"] = [_metric("count", "records")]
    else:
        prior_fields = next((s["select"] for s in scopes if s.get("select")), [])
        query["select"] = _identifiers(source, prior_fields)
        if query.get("extreme") and query["extreme"]["field"] not in query["select"]:
            query["select"].append(query["extreme"]["field"])
    return {"continuesPrevious": True, "queries": [query]}


def _record_query(requests, expectation):
    validated = [_canonical(r) for r in requests]
    goals = resolve_output_shapes(expectation, validated)
    first = validated[0]
    scope = {k: first[k] for k in ("dataset", "filters", "whereRelated") if k in first}
    for q in validated:
        if (
            q.get("offset")
            or q.get("groupBy")
            or any(q.get(k, []) != first.get(k, []) for k in ("dataset", "filters", "whereRelated"))
        ):
            return None
    projected = list(
        dict.fromkeys(p for q, goal in zip(validated, goals, strict=True) for p in [*q.get("select", []), *goal.fields])
    )
    # Model-generated output aliases have been resolved by resolve_output_shapes.
    return scope, _identifiers(first["dataset"], projected)


def _metric(op, alias, field=None):
    return {"op": op, "as": alias, **({"field": field} if field else {})}


def _rank_queries(scope, identifiers, question, today, mode, page_limit):
    source = scope["dataset"]
    field, date_label = _DEADLINES[source]
    day = today.isoformat()
    # Reuse every predicate of the verified scope, including previously confirmed
    # dates. Readout-specific bounds are added only to that branch's copy.
    past = {"field": field, "op": "during", "value": [None, (today - timedelta(days=1)).isoformat()]}
    future = {"field": field, "op": "during", "value": [day, None]}
    projection = list(dict.fromkeys([*identifiers, field]))
    base_filters = list(scope.get("filters", []))
    # Once a date filter or date window was explicitly fixed, records with missing dates
    # cannot be assigned to that window. Report only verified missing data in its scope.
    queries, roles = [], []

    def add(role, branch, bounds=None):
        if page_limit and "select" in branch:
            branch["limit"] = page_limit
        if bounds:
            branch["filters"] = [*base_filters, bounds]
        queries.append({**scope, **branch})
        roles.append(role)

    count_clause = re.split(r"[，,。？?；;]|其中|顺便", question, maxsplit=1)[0]
    include_total = (
        _is_count(count_clause, source) or source == "inspection_findings" and recheck_count(count_clause)
    ) and not _deadline_mode(count_clause, source)
    if include_total:
        add("scopeTotal", {"metrics": [_metric("count", "records"), _metric("countMissing", "missing", field)]})
    roster = bool(_roster(question)) or source == "inspection_findings" and recheck_roster(question)
    numeric = _is_count(question, source) or source == "inspection_findings" and recheck_count(question)
    if mode == "future":
        add("futureCount", {"metrics": [_metric("count", "records")]}, future)
        if roster:
            add("futureList", {"select": projection, "orderBy": [{"field": field, "direction": "asc"}]}, future)
    if mode == "undated":
        no_date = {"field": field, "op": "isNull"}
        add("undatedCount", {"metrics": [_metric("count", "records")]}, no_date)
        if roster:
            add("undatedList", {"select": projection}, no_date)
    if mode in {"overdue", "oldestPast", "priority"}:
        add("overdueCount", {"metrics": [_metric("count", "records")]}, past)
        if mode in {"priority", "oldestPast"}:
            add("oldest", {"select": projection, "extreme": {"field": field, "op": "min"}}, past)
        elif roster or not numeric:
            add("overdueList", {"select": projection, "orderBy": [{"field": field, "direction": "asc"}]}, past)
    if mode in {"priority", "upcoming", "earliest"}:
        bounds = future if mode != "earliest" else None
        if mode == "priority" or roster or numeric:
            add(
                "firstUpcoming" if bounds else "first",
                {"select": projection, "extreme": {"field": field, "op": "min"}},
                bounds,
            )
        else:
            add("dateUpcoming" if bounds else "date", {"metrics": [_metric("min", "firstDue", field)]}, bounds)
    if not include_total and mode != "undated":
        add("missing", {"metrics": [_metric("countMissing", "missing", field)]})
    return (
        queries,
        QueryShapes(tuple(AnswerShape("list") for _ in queries)),
        Readout(scope, tuple(roles), tuple(identifiers), field, date_label, day, (mode, day)),
    )


def _encounter_readout(question, request):
    query = _canonical(request)
    scope = {key: query[key] for key in ("dataset", "filters", "whereRelated") if key in query}
    single = any(
        item["field"] in _FEEDBACK_ID_FIELDS and item["op"] == "eq" for item in query.get("filters", ())
    ) or any(
        relation["relation"] == "feedback"
        and any(item["field"] in {"id", "number"} and item["op"] == "eq" for item in relation.get("filters", ()))
        for relation in query.get("whereRelated", ())
    )
    if single and not query.get("offset"):
        # One row per feedback stores its distinct account count. Use a scalar
        # result so the rendered answer and its evidence both carry the people unit.
        metric = _metric("sum", "encounteredPeople", "count")
        return [{**scope, "metrics": [metric]}], QueryShapes((AnswerShape("sum", ("count",)),)), None
    if re.search(r"各条|每条|分别", question):
        fields = ("feedback.number", "count")
        paging = {key: query[key] for key in ("limit", "offset") if key in query}
        ordering = [entry for entry in query.get("orderBy", ()) if entry["field"] in fields]
        detail = {**scope, **paging, "select": list(fields), **({"orderBy": ordering} if ordering else {})}
        return [detail], QueryShapes((AnswerShape("list", fields),)), None
    raise PlanMismatch("measure_grain", "每条反馈仅有各自的登记人数。请核对单条反馈或分别展示各条的登记人数。")


def plan_readout(question, requests, expectation, today, *, inherited=False):
    passthrough = requests, expectation, None
    if not isinstance(requests, list) or not 1 <= len(requests) <= 4 or any(not isinstance(q, dict) for q in requests):
        return passthrough
    source = requests[0].get("dataset")
    if not isinstance(source, str) or source not in DATASETS:
        return passthrough
    if len(requests) == 1 and _ENCOUNTER_PEOPLE.search(question):
        if source == "feedback_encounters":
            return _encounter_readout(question, requests[0])
        if source in {"feedback", "feedback_comments", "feedback_attachments"}:
            raise PlanMismatch("source", "请用反馈遇到人数数据集核对已登记的遇到人数。")
    if source != "quantity_sheets" and not inherited and len(requests) == 1 and counts_quantity_sheets(question):
        q = _canonical(requests[0])
        if (
            source != "quantity_rows"
            or q.get("whereRelated")
            or q.get("groupBy")
            or q.get("extreme")
            or q.get("offset")
        ):
            raise PlanMismatch("source", "数量统计表的张数需按保存的表头统计。")
        if any(not f["field"].startswith("sheet.") and f["field"] != "sheetId" for f in q.get("filters", ())):
            raise PlanMismatch("source", "所选逐日行条件需在表头上按关联记录核对。")
        filters = [
            {**f, "field": f["field"].removeprefix("sheet.") if f["field"] != "sheetId" else "id"}
            for f in q.get("filters", ())
        ]
        return (
            [{"dataset": "quantity_sheets", "filters": filters, "metrics": [_metric("count", "records")]}],
            {"operation": "count"},
            None,
        )
    named = [
        key
        for key, pattern in (
            ("inspection_findings", r"巡检异常|巡查异常"),
            ("iacuc_projects", r"伦理项目|伦理批件"),
            ("placement_tasks", r"进驻任务|入房任务"),
        )
        if re.search(pattern, question)
    ]
    if len(named) == 1 and source != named[0] and _deadline_mode(question, named[0]) and len(requests) == 1:
        raise PlanMismatch("source", "请按用户指定的业务对象核对登记期限。")
    if source == "system_users" and len(requests) == 1 and (flags := account_flags(question)):
        q = _canonical(requests[0])
        # An explicitly selected person's permissions must be read from their row, even when false.
        named = any(f["field"] in {"displayName", "id"} and f["op"] in {"person", "eq"} for f in q.get("filters", ()))
        if named and not q.get("groupBy") and not q.get("extreme") and not q.get("offset"):
            fields = list(dict.fromkeys(["displayName", *flags, *q.get("select", ())]))
            query = {k: q[k] for k in ("dataset", "whereRelated", "limit") if k in q}
            # A Boolean about a named account is the result rather than an eligibility condition.
            query["filters"] = [f for f in q.get("filters", ()) if f["field"] not in flags]
            return [{**query, "select": fields}], QueryShapes((AnswerShape("list", tuple(fields)),)), None
    mode = _deadline_mode(question, source)
    counting = _is_count(question, source) or source == "inspection_findings" and recheck_count(question)
    if not mode and not counting:
        return passthrough
    if not (record := _record_query(requests, expectation)):
        return passthrough
    scope, identifiers = record
    metrics = [m for q in requests for m in q.get("metrics", [])]
    if mode and all(m["op"] in {"count", "min", "max", "countMissing"} for m in metrics):
        field = _DEADLINES[source][0]
        filters = list(scope.get("filters", ()))
        if (
            not inherited
            and not calendar_periods(question, today)
            and not re.search(r"有(?:填|登记)|已(?:填|登记)|只看.{0,5}(?:非空|有期限)|不含空|仅有期限", question)
        ):
            # These exact boundaries are supplied by the local buckets. Keeping
            # an inferred future/not-null bound in the common scope would make the
            # overdue and missing counters falsely report zero.
            day = today.isoformat()
            filters = [
                f
                for f in filters
                if not (
                    f["field"] == field
                    and (
                        f["op"] == "notNull"
                        or f.get("value") == day
                        and f["op"] in {"gte", "lt"}
                        or f["op"] == "during"
                        and f.get("value") == [day, None]
                    )
                )
            ]
        if source in {"inspection_findings", "placement_tasks"} and not any(f["field"] == "status" for f in filters):
            due_open = (
                source == "inspection_findings"
                and mode in {"priority", "overdue", "oldestPast", "upcoming", "future"}
                and not re.search(r"历史|结案|关闭|解决|不分状态|不限状态|全部状态", question)
            )
            if due_open or _PRIORITY.search(question) or re.search(r"待|还没|未处理|未完成|待办", question):
                if source == "inspection_findings" and re.search(r"待复查|等复查|等待复查", question):
                    filters.append({"field": "status", "op": "eq", "value": "pending_recheck"})
                else:
                    values = (
                        ["pending", "reserved"]
                        if source == "placement_tasks"
                        else ["pending", "in_progress", "pending_recheck"]
                    )
                    filters.append({"field": "status", "op": "in", "value": values})
        if source == "inspection_findings":
            asked_fields = {
                "responsible": r"处置人员|负责人|谁负责",
                "room.name": r"哪个房间|哪个饲养间|房间名",
                "severity": r"异常等级|严重程度",
                "module": r"评估模块|哪个模块",
                "status": r"处置状态|状态是什么",
                "actionNote": r"处置说明|处置备注",
                "inspectionId": r"巡检编号|巡检单号",
            }
            identifiers = ["id", *(path for path, pattern in asked_fields.items() if re.search(pattern, question))]
        scope = {**scope, "filters": filters}
        return _rank_queries(
            scope, identifiers, question, today, mode, next((q["limit"] for q in requests if "limit" in q), None)
        )
    if not counting or any(m["op"] != "count" or m.get("field") not in (None, *DATASETS[source].key) for m in metrics):
        return passthrough
    if (
        inherited
        and len(requests) == 1
        and requests[0].get("extreme")
        and source == "inspection_findings"
        and not _roster(question)
    ):
        query = requests[0]
        if query["extreme"] == {"field": "recheckDueDate", "op": "min"}:
            return (
                requests,
                QueryShapes((AnswerShape("list"),)),
                Readout(scope, ("tieCount",), ("id",), "recheckDueDate", "复查期限"),
            )
    if any(q.get("extreme") for q in requests):
        return passthrough
    # A detail page can answer "which" but never establishes an overall count.
    if not (_roster(question) or source == "feedback" and wants_feedback_titles(question)):
        if re.search(r"日期|哪天|何时|最早|最迟|最晚|多少钱|金额是多少", question):
            return passthrough
        if metrics:
            return passthrough
        return [{**scope, "metrics": [_metric("count", "records")]}], {"operation": "count"}, None
    detail = next((q for q in requests if q.get("select")), requests[0])
    show = {k: detail[k] for k in ("limit", "orderBy") if k in detail and not detail.get("metrics")}
    queries = [{**scope, "metrics": [_metric("count", "records")]}, {**scope, "select": identifiers, **show}]
    goals = QueryShapes((AnswerShape("count"), AnswerShape("list", tuple(identifiers))))
    remembered = queries[0] if source == "feedback" else {**scope, "select": identifiers}
    return queries, goals, Readout(remembered, ("total", "roster"), tuple(identifiers))


def _names(result, identifiers, field=None):
    labels = []
    for row in result["rows"][:5]:
        values = [str(row[p]) for p in identifiers if p != field and row.get(p) not in (None, "")]
        if values:
            labels.append(" · ".join(values[:3]))
    listed = "、".join(labels)
    return listed + (
        " 等（明细可展开）" if listed and (len(result["rows"]) > 5 or result["nextOffset"] is not None) else ""
    )


def render_readout(readout, results, answer, evidence):
    if not readout:
        return answer, evidence
    count_unit = "条"
    source = DATASETS[readout.scope["dataset"]].label
    parts, items, missing = [], [], []
    for index, (role, result) in enumerate(zip(readout.parts, results, strict=True)):
        rows = result["rows"]
        names = _names(result, readout.identifiers, readout.field)
        value = rows[0].get(readout.field, rows[0].get("firstDue")) if rows else None
        if role in {"missing", "scopeTotal"} and (n := rows[0]["missing"]):
            missing.append(f"{n} 条未登记{readout.date_label}，到期顺序待核实")
        if role == "missing":
            label, text = "期限缺项", ""
        elif role == "undatedCount":
            label, text = "未登记期限", f"未登记{readout.date_label}的{source}共 {rows[0]['records']} 条"
        elif role == "tieCount":
            label = "同日到期的并列记录数"
            text = (
                f"{value} 同日到期的巡检异常共 {result['matchedCount']} 条" if rows else "没有可核实复查期限的并列记录"
            )
        elif role == "futureCount":
            label, text = "未过期数量", f"今天起有明确{readout.date_label}的{source}共 {rows[0]['records']} 条"
        elif role in {"total", "scopeTotal", "overdueCount"}:
            label = "逾期数量" if role == "overdueCount" else "记录总数"
            n = rows[0]["records"]
            text = f"{source}已逾期 {n} 条" if role == "overdueCount" else f"符合条件的{source}共 {n} 条"
        elif role in {"roster", "overdueList", "undatedList", "futureList"}:
            label = {
                "roster": "匹配名单",
                "overdueList": "逾期名单",
                "undatedList": "未登记期限的名单",
                "futureList": "未过期名单",
            }[role]
            text = names
        else:
            label = {
                "oldest": "最早逾期",
                "first": "最早期限",
                "firstUpcoming": "接下来最早到期",
                "dateUpcoming": "接下来最早到期",
                "date": "最早期限",
            }[role]
            text = (
                f"{label}为 {value}"
                + (f"，同日共 {result['matchedCount']} 条" if result.get("matchedCount") is not None else "")
                + (f"，{names}" if names else "")
                if value
                else (
                    "从今天起没有已登记的到期记录"
                    if role in {"firstUpcoming", "dateUpcoming"}
                    else "没有已登记的期限"
                    if role in {"date", "first"}
                    else ""
                )
            )
        if text:
            parts.append(text)
        original = next((item for item in evidence.get("items", ()) if index in item.get("resultIndexes", ())), {})
        item = {
            **original,
            "label": label,
            "basis": original.get("basis") or f"{source}，{readout.date_label or '按完整筛选范围核对记录'}",
            "unit": "日期" if role in {"oldest", "first", "firstUpcoming", "date", "dateUpcoming"} else count_unit,
            "resultIndexes": [index],
        }
        items.append(item)
    evidence = {**evidence, "items": items}
    if missing:
        evidence["missing"] = list(dict.fromkeys([*evidence.get("missing", []), *missing]))
        evidence["completeness"] = "partial"
        evidence["dataCompleteness"] = "partial"
    elif not evidence.get("missing"):
        # An empty overdue bucket is a verified zero, even when another bucket
        # has upcoming entries. Pagination still affects the legacy combined status.
        evidence["dataCompleteness"] = "complete"
        if evidence.get("coverage") != "paged":
            evidence["completeness"] = "complete"
    return "。".join([*parts, *missing]) + "。", evidence
