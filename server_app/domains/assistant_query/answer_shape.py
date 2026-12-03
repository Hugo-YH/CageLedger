"""Match a user's requested output to the validated query before reading any business rows."""

import re
from dataclasses import dataclass

from .enum_filters import normalize_enum_filters
from .grounding import _field, _requested_event, _temporal, period_filters
from .model import QueryError
from .planner_syntax import planner_syntax
from .query import DATASETS, MAX_COLUMNS, Query
from .review_policy import count_display_fields


class PlanMismatch(QueryError):
    """Only the fixed diagnostic code may be sent to the planner."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class AnswerShape:
    operation: str = ""
    fields: tuple[str, ...] = ()
    groups: tuple[str, ...] = ()
    metric_targets: tuple[tuple[str, str | None], ...] = ()


_OPERATIONS = {"list", "count", "sum", "min", "max", "compare"}
_AS_FIELD = {
    "displayName": r"姓名|名字|叫什么",
    "name": r"名称|姓名|名字|叫什么",
    "roomName": r"房间名|饲养间名|饲养间.{0,4}(?:叫什么|名字)",
    "documentNumber": r"单号|单据编号",
    "batchNo": r"批号|批次编?号",
    "amount": r"金额",
    "department": r"部门|科室",
    "actualMoveInDate": r"实际(?:进|入)[驻房].{0,4}(?:日|时间)|(?:哪天|哪日|什么时间).{0,4}(?:进|入)",
}
_RECORD_COUNT = re.compile(
    r"(?<![哪那这前后])(?:多少|几)\s*(?:次|条|份|笔|批(?:次)?)(?![年月])|(?:接收|到货|发生|登记|扫码)的?次数"
)
_WANTS_DATE = re.compile(r"哪[一几]?天|哪(?:一)?日|何时|什么时候|日期|时间|几月几[日号]")
_RANKED_ENTITIES = re.compile(
    r"(?:谁|哪(?:种|条|笔|一?项|个(?:人|项目|任务|批次|房间)|间|个房|些)).{0,12}(?:最早|最晚|最迟)|(?:最早|最晚|最迟).{0,10}(?:是谁|有哪些|哪条|哪个)"
)
_HAS_DETAIL = re.compile(r"明细|名单|清单|每(?:条|笔)|分别列出|有哪些|列出.{0,10}(?:编号|姓名|名称)")


def read_shape(expectation):
    if expectation is None:
        return AnswerShape()
    if not isinstance(expectation, dict) or expectation.keys() - {"operation", "fields", "groupBy"}:
        raise PlanMismatch("answer_shape", "请用目录中的字段描述用户想看到的结果。")
    operation = expectation.get("operation")
    if not isinstance(operation, str) or operation not in _OPERATIONS:
        raise PlanMismatch("answer_shape", "请明确用户所问的统计方式或明细。")
    parts = []
    for key in ("fields", "groupBy"):
        items = expectation.get(key, [])
        if (
            not isinstance(items, list)
            or len(items) > MAX_COLUMNS
            or any(not isinstance(x, str) or len(x) > 128 for x in items)
        ):
            raise PlanMismatch("answer_shape", "结果字段必须来自当前能力的字段目录。")
        parts.append(tuple(dict.fromkeys(items)))
    return AnswerShape(operation, *parts)


@dataclass(frozen=True)
class QueryShapes:
    """Local-only per-query goals, in the same order as the validated plan."""

    shapes: tuple[AnswerShape, ...]


def unpack_answer_shape(plan):
    if not isinstance(plan, dict):
        return plan, None
    plan = planner_syntax(plan)
    top = plan.get("answerShape")
    read_shape(top)
    result = {key: value for key, value in plan.items() if key != "answerShape"}
    queries = plan.get("queries")
    if not isinstance(queries, list) or not any(isinstance(q, dict) and "answerShape" in q for q in queries):
        return result, top
    if not 1 <= len(queries) <= 4 or not all(isinstance(q, dict) for q in queries):
        raise PlanMismatch("answer_shape", "请按每项查询分别描述所问结果。")
    nested = [q.get("answerShape") for q in queries]
    scopes = tuple(read_shape(item) for item in nested)
    result["queries"] = [{k: v for k, v in q.items() if k != "answerShape"} for q in queries]
    if top is not None:
        return result, top
    if len(queries) == 1:
        return result, nested[0]
    return result, QueryShapes(scopes)


def declared_shapes(expectation, n):
    if isinstance(expectation, QueryShapes):
        if len(expectation.shapes) != n:
            raise PlanMismatch("answer_shape", "查询项数与所问结果不对应。")
        return expectation.shapes
    return (read_shape(expectation),) * n


def resolve_output_shapes(expectation, requests):
    """Bind answer fields in the namespace of each already compiled query.

    Metric output aliases are presentation names. Only trusted operation/operand
    pairs survive this boundary; the alias is never a new schema or grouping key.
    """
    goals = declared_shapes(expectation, len(requests))
    result = []
    for request, goal in zip(requests, goals, strict=True):
        scope = [request] if isinstance(expectation, QueryShapes) else requests
        fields, targets = [], []
        for group in goal.groups:
            if not any(_field(q["dataset"], group) for q in scope):
                raise PlanMismatch("answer_group", "分组字段应当是目录中登记的维度。")
        for name in goal.fields:
            owners = [(q, m) for q in scope for m in q.get("metrics", ()) if m["as"] == name]
            if not owners:
                if not any(_field(q["dataset"], name) for q in scope):
                    raise PlanMismatch("answer_field", "所问字段在所选数据来源中不可用。")
                if _field(request["dataset"], name):
                    fields.append(name)
                continue
            if len(owners) != 1:
                raise PlanMismatch("answer_alias_scope", "多项查询使用了相同的输出名，请按查询分别声明指标。")
            owner, metric = owners[0]
            op, operand = metric["op"], metric.get("field")
            # Do not let an invented alias stand in for a different legitimate
            # field, including when SQLite would ignore the case difference.
            collision = any(
                k.casefold() == name.casefold() and (q is not owner or operand != k)
                for q in scope
                for k in DATASETS[q["dataset"]].fields
            )
            if collision:
                raise PlanMismatch("answer_alias_field", "统计指标名称与其他业务字段重名。")
            if owner is not request:
                continue
            family = "count" if op in {"countDistinct", "countMissing"} else op
            if goal.operation not in {"list", "compare", family}:
                raise PlanMismatch("answer_measure", "所问输出列与声明的统计方式不一致。")
            targets.append((op, operand))
            if operand is not None:
                fields.append(operand)
        result.append(
            AnswerShape(goal.operation, tuple(dict.fromkeys(fields)), goal.groups, tuple(dict.fromkeys(targets)))
        )
    return result


def _mentioned(question, path, spec):
    name = path.rsplit(".", 1)[-1]
    if spec.label in question:
        return True
    return name in _AS_FIELD and bool(re.search(_AS_FIELD[name], question))


_DATE_OUTPUT = re.compile(
    r"哪[一几]?天|哪(?:一)?日|几月几[日号]|几号|何时|什么(?:时候|时间|日期|日子)|"
    r"(?:日期|时间|期限|限期)(?:是|为|在)?(?:几[日号]|哪|多少)|"
    r"(?:给出|列出|显示|附上|告诉我|只要)(?:具体|对应|实际|所问)?(?:的)?(?:日期|时间|期限)(?!范围|条件|内|为)|"
    r"(?:最早|最先|最晚|最迟|最近|临近)(?:的)?(?:日期|时间|期限|截止日)"
)
_CLOSEST = re.compile(
    r"最近(?![一二两三四五六七八九十百零〇0-9几]+(?:个?[天周月年]|次(?:记录|的)?都|项|条)|一段|期间|以来)|临近|临期"
)
_DEADLINE_LABEL = re.compile(r"截止|到期|期满|期限|计划.{0,5}(?:日期|时间)|预定.{0,5}(?:日期|时间)")
_PENDING = re.compile(
    r"待(?:办|处理|复查|完成|入房|进驻|审核|提交)|未(?:办|处理|完成|到期)|尚未|还没|接下来|预定|预计|计划|该复查|需要复查"
)


def _event_field(dataset, question):
    event = _requested_event(dataset, question)
    if event:
        return event
    deadlines = [
        key
        for key, spec in DATASETS[dataset].fields.items()
        if _DEADLINE_LABEL.search(spec.label) and _temporal(dataset, key)
    ]
    return deadlines[0] if len(deadlines) == 1 and re.search(r"截止|到期|有效期|期限|期满|限期", question) else None


# Business terms differ between reimbursement, settlement and rate sources. A
# "balance" belongs to the selected record's own ledger; never derive it by
# subtracting two unrelated totals.
_AMOUNT_ASK = re.compile(
    r"金额|多少钱|多少[元块]|费用|价[格钱]|单价|余额|款项|还[剩余差欠]|(?:那|这)(?:一)?(?:笔|部分).{0,5}多少"
)
_AMOUNT_PARTS = (
    (("unallocated",), r"未分[配摊]|待分[配摊]|尚未分|还没.{0,3}分[配摊]|剩.{0,5}(?:可分|分配)|还(?:能|可)(?:以)?分"),
    (("allocated",), r"已(?:经)?分[配摊]|分[配摊]了|已(?:经)?核销|核销了"),
    (("payable", "payableAmount"), r"应[缴付交]|自己(?:承担|支付)|自付"),
    (("paid",), r"已(?:经)?[缴付交]|(?:实缴|实付)|[缴付交]了"),
    (("unpaid", "outstanding"), r"未(?:缴|付|交|清)|待清|尚欠|未结清|还差|还欠|还没[缴付交]|没结清"),
    (("unallocated", "unpaid", "outstanding"), r"余额|余款|还剩|剩余.{0,3}(?:款|金额|钱)|剩下.{0,5}(?:钱|多少)"),
    (("internalPrice",), r"内[部单位].{0,4}(?:价|收费)|内部价"),
    (("externalPrice",), r"对外|外部.{0,4}(?:价|收费)"),
    (("supportAmount",), r"单位支持|单位.{0,6}(?:承担|补贴|支持)|单位承担"),
    (("grossAmount",), r"产生.{0,5}饲养费|减免前|支持前"),
)


def _money_question(question):
    return not (_RECORD_COUNT.search(question) and not re.search(r"多少(?:钱|元)|金额是多少", question)) and (
        _AMOUNT_ASK.search(question)
        or re.search(r"(?:分配|核销|未缴|应缴|缴了|内部价|外部价|支持).{0,8}多少", question)
    )


def amount_components(question):
    if not _money_question(question):
        return set()
    return {field for keys, pattern in _AMOUNT_PARTS if re.search(pattern, question) for field in keys}


def amount_fields(question, dataset, projected):
    if not _money_question(question):
        projected_money = [p for p in projected if (spec := _field(dataset, p)) and spec.kind == "money"]
        scalar = re.search(r"多少|多大数额", question)
        other_unit = _RECORD_COUNT.search(question) or re.search(
            r"几[只笼]|多少(?:只|笼|天|个|人|个月)|数量|日期|天数|多少倍|比例|百分", question
        )
        # An unfamiliar qualifier is common in speech. When the planner has
        # projected a monetary breakdown, retain each named figure as evidence.
        return tuple(projected_money) if len(projected_money) > 1 and scalar and not other_unit else ()
    available = tuple(dict.fromkeys([*projected, *DATASETS[dataset].fields]))
    monetary = [p for p in available if (spec := _field(dataset, p)) and spec.kind == "money"]
    requested = amount_components(question)
    exact = [p for p in monetary if _field(dataset, p).label in question and _field(dataset, p).label != "金额"]
    components = [p for p in monetary if p.rsplit(".", 1)[-1] in requested]
    if components or exact:
        return tuple(dict.fromkeys([*components, *exact]))
    # If the user asks for an amount in a broad detail row, show each selected
    # amount under its own catalog label. A total cannot stand in for a component.
    return tuple(p for p in projected if p in monetary) if not requested else ()


def account_flags(question):
    if re.search(r"几个|几名|几位|多少|条数|总数", question):
        return ()
    if not re.search(
        r"是否|是不是|有没有|能不?能|能否|可否|可不可以|了没|吗|有无|啥状态|什么状态|状态.{0,4}(?:怎样|如何|是什么)|"
        r"(?:核对|看看|确认|列出|查看).{0,35}(?:启用状态|账号状态|账户状态|结算锁定权限|结算锁定授权)|"
        r"(?:能|可以).{0,10}锁.{0,10}[？?]",
        question,
    ):
        return ()
    fields = []
    # A status used to identify people (e.g. “已启用的账号”) stays a qualifier.
    active_question = re.sub(r"(?:已|未)?(?:启用|停用|禁用)的", "", question)
    if re.search(r"启用|停用|禁用|停了|能(?:否|不能)(?:正常)?登[录陆]|账号状态|账户状态", active_question):
        fields.append("active")
    lock_question = re.sub(r"(?:有|无|有权|可以)(?:结算锁定(?:权限|授权)|锁定结算)的", "", question)
    if re.search(
        r"(?:结算|账单|权限|授权|能否|能不能|可以).{0,8}锁(?:定|账)?|锁(?:定|住)?.{0,8}(?:结算|账单|权限|授权)",
        lock_question,
    ):
        fields.append("canLockBilling")
    return tuple(fields)


def _focus(question, dataset, selected, declared):
    # A literal under an equality filter can also occur in the question, but only
    # field labels (never values or SQL) can identify a column for the answer.
    named = [p for p in selected if (spec := _field(dataset, p)) and _mentioned(question, p, spec)]
    event = _event_field(dataset, question) if _DATE_OUTPUT.search(question) else None
    monetary = amount_fields(question, dataset, (*selected, *declared))
    if monetary and amount_components(question):
        # Keep explicit identifiers and other requested information, but do not
        # present a generic "amount" column as the answer to a named component.
        named = [p for p in named if _field(dataset, p).kind != "money" or p in monetary]
        declared = [p for p in declared if _field(dataset, p).kind != "money" or p in monetary]
    return tuple(
        dict.fromkeys(
            [
                *(f for f in account_flags(question) if dataset == "system_users" and (f in selected or f in declared)),
                *monetary,
                *([event] if event and _temporal(dataset, event) else []),
                *declared,
                *named,
            ]
        )
    )


@dataclass(frozen=True)
class DateRank:
    field: str
    op: str
    boundary: str | None
    details: bool


def _date_rank(question, request, declared):
    first = re.search(r"最早|最先", question)
    last = re.search(r"最晚|最迟|最新", question)
    future = re.search(r"下一(?:次|个|批|轮|项)|即将|将要|临近|临期|快要|快到期", question)
    past = re.search(
        r"上一次|上次|已经.{0,4}(?:完成|到期|处理|接收|复查)|已过期|已到期|最近一次.{0,12}(?:到货|收货|接收|实际入房|已入房)",
        question,
    )
    nearest = _CLOSEST.search(question)
    if first and last or not (future or nearest or first or last or re.search(r"上一次|上次", question)):
        return None
    # "哪个日期" asks for the date itself; "哪个项目" asks for the records at that date.
    entity_question = re.sub(r"哪一?个(?:具体)?(?:日期|时间点?|日子|工作日|月份?)", "", question)
    details = bool(
        _RANKED_ENTITIES.search(entity_question)
        or re.search(
            r"哪(?:些|条|笔|一?[份个批项张组间])|(?:名单|名称|批号|单号|编号).{0,4}(?:清单|是[谁哪什]|有哪)|列出.{0,10}(?:项目|记录|清单|名单|名称|编号|单号|批号)|分别是谁",
            entity_question,
        )
    )
    if not (
        details
        or _DATE_OUTPUT.search(question)
        or _WANTS_DATE.search(question)
        and (first or last or future or past or nearest)
    ):
        return None
    dataset = request["dataset"]
    field = _event_field(dataset, question)
    if not field:
        candidates = [
            *declared.fields,
            *request.get("select", ()),
            *(m.get("field") for m in request.get("metrics", ())),
            *(o["field"] for o in request.get("orderBy", ())),
        ]
        candidates = list(dict.fromkeys(p for p in candidates if p and _temporal(dataset, p)))
        if len(candidates) != 1:
            return None
        field = candidates[0]
    spec = _field(dataset, field)
    if not spec or (spec.kind != "date" and not spec.label.endswith("时间")):
        return None
    if nearest and not past and not future:
        is_deadline = bool(_DEADLINE_LABEL.search(spec.label))
        awaiting = _PENDING.search(question) or any(
            f.get("field") == "status"
            and f.get("op") in {"eq", "in"}
            and all(
                isinstance(v, str) and (v.startswith("pending") or v in {"reserved", "scheduled"})
                for v in (f["value"] if f["op"] == "in" else [f["value"]])
            )
            for f in request.get("filters", ())
        )
        if is_deadline and (awaiting or re.search(r"到期|截止|期满|限期|应在|有效期", question)):
            future = True
        elif re.search(r"实际|已(?:经)?发生|曾经|已完成|已提交|过期", question):
            past = True
        elif not first and not last:
            raise PlanMismatch("date_direction", "要查接下来临近的日期，还是最近一次已发生的日期？")
    # A "latest" date within an upcoming set still uses MAX; "closest upcoming"
    # means MIN. Past events reflect the opposite nearest boundary.
    op = "min" if first or (future and not past and not last) else "max"
    bound = "lte" if past else "gte" if future else None
    return DateRank(field, op, bound, details)


def _display_fields(question, request, declared):
    dataset = request["dataset"]
    fields = [p for p in declared.fields if _field(dataset, p)]
    if declared.operation in {"count", "sum", "min", "max", "compare"}:
        operands = {m.get("field") for m in request.get("metrics", ())}
        conditions = {f["field"] for f in request.get("filters", ())}
        if not _DATE_OUTPUT.search(question):
            fields = [
                p
                for p in fields
                if p not in conditions or p in operands or p in request.get("groupBy", ()) or not _temporal(dataset, p)
            ]
        if declared.operation == "count" and not _HAS_DETAIL.search(question) and counts_records(request, question):
            fields = count_display_fields(question, request, fields)
    return fields


def shape_for(question, request, declared):
    dataset = request["dataset"]
    selected = request.get("select", [])
    fields = _display_fields(question, request, declared)
    focus = _focus(question, dataset, selected, fields)
    groups = tuple(p for p in declared.groups if _field(dataset, p))
    rank = _date_rank(question, request, declared)
    if rank:
        if rank.details:
            ids = [
                path
                for path in selected
                if path != rank.field
                and (
                    path in DATASETS[dataset].key
                    or path.rsplit(".", 1)[-1]
                    in {"name", "roomName", "facility", "iacuc", "batchNo", "documentNumber", "displayName", "code"}
                )
            ]
            return AnswerShape("list", tuple(dict.fromkeys([*ids, *focus, rank.field])), groups)
        return AnswerShape(rank.op, (rank.field,), groups)
    # Counting observations is distinct from summing a stored count of their children.
    # E.g. a scan is an event, each scan may have a findingCount.
    mentions_counter = any(
        key.endswith("Count")
        and (spec.label in question or spec.label.removesuffix("数量").removesuffix("数") in question)
        for key, spec in DATASETS[dataset].fields.items()
        if len(spec.label.removesuffix("数量").removesuffix("数")) >= 2
    )
    # An elliptical follow-up can name only the unit ("加起来多少条") after
    # listing a per-record counter. Preserve a planned sum of that counter.
    # An explicit request for event occurrences or rows still counts records.
    additive = re.search(r"加起来|加在一起|合起来|相加|累加|求和|总和|合计", question)
    explicit_records = re.search(r"(?:多少|几)次|次数|(?:多少|几)条(?:记录|明细|数据)", question)
    if additive and not explicit_records:
        counters = [
            m["field"]
            for m in request.get("metrics", ())
            if m["op"] == "sum"
            and m["field"].rsplit(".", 1)[-1].endswith("Count")
            and _field(dataset, m["field"]).kind == "integer"
        ]
        if len(counters) == 1 and (not declared.operation or declared.operation in {"sum", "compare"}):
            return AnswerShape("sum", tuple(counters), groups)
    if _RECORD_COUNT.search(question) and not _HAS_DETAIL.search(question) and not mentions_counter:
        return AnswerShape("count", (), groups)
    return AnswerShape(declared.operation, focus, groups)


def _canonical(request):
    if not isinstance(request, dict):
        raise QueryError("查询格式无效")
    projection, groups = request.get("select"), request.get("groupBy")
    if (
        isinstance(projection, list)
        and isinstance(groups, list)
        and groups
        and len(projection) == len(groups)
        and all(isinstance(x, str) for x in [*projection, *groups])
        and set(projection) == set(groups)
    ):
        request = {k: v for k, v in request.items() if k != "select"}
    # Even when refining a query's presentation, invalid fields, filters, orders
    # and limits must fail validation, never be silently dropped by normalization.
    Query(request)
    return request


def _aggregate(request, operation, field=None):
    metric = {"op": operation, **({"field": field} if field else {}), "as": "answerValue"}
    while metric["as"] in request.get("groupBy", ()):
        metric["as"] += "_"
    result = {k: v for k, v in request.items() if k not in {"select", "orderBy", "metrics"}}
    if request.get("offset"):
        raise PlanMismatch("answer_window", "请按完整范围查询统计结果。")
    return {**result, "metrics": [metric]}


def counts_records(request, question):
    spec = DATASETS[request["dataset"]]
    for metric in request.get("metrics", ()):
        op, field = metric["op"], metric.get("field")
        if op == "count" and (not field or field in spec.key):
            return True
        if op == "countDistinct" and (spec.key == (field,) or re.search(r"去重|不同|不重复", question)):
            return True
    return False


def independently_matched_unit(request, shape, question):
    """Establish a unit locally only when the question unambiguously names its event and grain."""
    dataset = request["dataset"]
    if shape.operation == "count" and counts_records(request, question):
        if dataset == "intake_receipts" and re.search(r"接收|到货|签收|收货", question):
            return bool(re.search(r"几次|多少次|次数", question))
        return bool(_RECORD_COUNT.search(question) and DATASETS[dataset].label in question)
    if shape.operation in {"min", "max"} and _WANTS_DATE.search(question):
        field = _event_field(dataset, question)
        return bool(
            field and any(m.get("field") == field and m["op"] == shape.operation for m in request.get("metrics", ()))
        )
    return False


def normalize_answer_queries(question, requests, *, expectation=None, today=None, inherited=False):
    if not isinstance(requests, list) or not 1 <= len(requests) <= 4:
        raise QueryError("一次可执行一至四项业务查询")
    normalized = [normalize_enum_filters(question, _canonical(q), inherited=inherited) for q in requests]
    declared = resolve_output_shapes(expectation, normalized)
    per_query = isinstance(expectation, QueryShapes)
    if len(normalized) > 1 and not per_query:
        return normalized  # A global goal may be met by the primary query and supplemented by details.
    return [
        _normalize_result(question if len(normalized) == 1 else "", request, shape, today)
        for request, shape in zip(normalized, declared, strict=True)
    ]


def _rank_bound(dataset, rank, today):
    field = rank.field
    if rank.boundary and today:
        predicate = {"field": field, "op": rank.boundary, "value": today.isoformat()}
        if _field(dataset, field).kind != "date":
            dates = [today.isoformat(), None] if rank.boundary == "gte" else [None, today.isoformat()]
            predicate = {"field": field, "op": "during", "value": dates}
        return predicate
    return None


def relative_rank_matches(request, question, declared, today):
    rank = _date_rank(question, request, declared)
    if not rank or not (predicate := _rank_bound(request["dataset"], rank, today)):
        return None
    if _event_field(request["dataset"], question) != rank.field:
        return None
    dated = [f for f in request.get("filters", ()) if f["field"] == rank.field and f["op"] != "notNull"]
    return dated == [predicate]


def review_only_inverts_verified_rank(question, requests, correction, *, today):
    """Only disregard a proposed reversal of a proven scalar deadline. Other objections stand."""
    if not isinstance(correction, dict) or correction.keys() - {"queries", "answerShape", "continuesPrevious"}:
        return False
    if len(requests) != 1 or not isinstance(correction.get("queries"), list) or len(correction["queries"]) != 1:
        return False
    current = requests[0]
    if current.get("groupBy") or current.get("extreme") or current.get("whereRelated") or current.get("offset"):
        return False
    try:
        clean, expectation = unpack_answer_shape(correction)
        proposal = _canonical(clean["queries"][0])
        shape = read_shape(expectation)
        rank = _date_rank(question, current, AnswerShape())
    except (QueryError, PermissionError):
        return False
    if not rank or rank.details or relative_rank_matches(current, question, AnswerShape(), today) is not True:
        return False
    if (
        proposal["dataset"] != current["dataset"]
        or proposal.get("whereRelated")
        or proposal.get("groupBy")
        or proposal.get("offset")
    ):
        return False
    if shape.groups or shape.fields and shape.fields != (rank.field,):
        return False
    members = [m for m in current.get("metrics", ()) if m["op"] != "countMissing"]
    proposed = proposal.get("metrics", ())
    if not (len(members) == len(proposed) == 1 and members[0].get("field") == proposed[0].get("field") == rank.field):
        return False
    inverse = "max" if rank.op == "min" else "min"
    if members[0]["op"] != rank.op or proposed[0]["op"] != inverse or shape.operation not in {"", inverse}:
        return False
    # Only the locally derived business-day boundary may be omitted by the
    # reviewer (which never receives its value). Every other filter must match.
    bound = _rank_bound(current["dataset"], rank, today)
    left = [f for f in current.get("filters", ()) if f != bound]
    right = [f for f in proposal.get("filters", ()) if f != bound]
    return len(left) == len(right) and all(left.count(f) == right.count(f) for f in left)


def _ranked_request(request, rank, today, shape):
    field = rank.field
    filters = list(request.get("filters", ()))
    predicate = _rank_bound(request["dataset"], rank, today)
    if predicate and predicate not in filters:
        filters.append(predicate)
    request = {**request, "filters": filters}
    if rank.details:
        if request.get("groupBy") or any(
            m.get("field") != field or m["op"] not in {"min", "max"} for m in request.get("metrics", ())
        ):
            raise PlanMismatch("answer_rank", "请从同一筛选范围列出并列的极值记录。")
        if request.get("offset"):
            raise PlanMismatch("answer_window", "请先核对完整范围的极值。")
        selected = list(dict.fromkeys([*shape.fields, *request.get("select", ())]))
        if not set(selected) - {field}:
            dataset = DATASETS[request["dataset"]]
            identifier = next(
                (key for key in ("iacuc", "batchNo", "documentNumber", "code", "name") if key in dataset.fields),
                dataset.key[0],
            )
            selected.insert(0, identifier)
        return {
            **{k: v for k, v in request.items() if k not in {"metrics", "orderBy"}},
            "select": selected,
            "extreme": {"field": field, "op": rank.op},
        }
    metrics = request.get("metrics", ())
    if not metrics or all(m["op"] in {"min", "max"} and m.get("field") == field for m in metrics):
        if metrics and all(m["op"] == rank.op for m in metrics):
            return request
        return _aggregate(request, rank.op, field)
    return request


def _normalize_result(question, request, declared, today):
    dataset = request["dataset"]
    candidates = [
        *request.get("select", ()),
        *declared.fields,
        *(m["field"] for m in request.get("metrics", ()) if "field" in m),
    ]
    if (
        amount_components(question)
        and any(f.kind == "money" for f in DATASETS[dataset].fields.values())
        and not amount_fields(question, dataset, candidates)
    ):
        raise PlanMismatch("money_component", "请核对能提供该项金额的来源和字段。")
    shape = shape_for(question, request, declared)
    if rank := _date_rank(question, request, declared):
        request = _ranked_request(request, rank, today, shape)
    metrics = request.get("metrics", ())
    if shape.groups and not set(shape.groups) <= set(request.get("groupBy", ())):
        raise PlanMismatch("answer_group", "请按用户所问维度分组。")
    declared_count = any(
        not question
        or op == "countMissing"
        and re.search(r"缺|没填|未(?:填|提供|登记)|空白", question)
        or op == "count"
        and field
        and re.search(r"有值|已填写|有登记值", question)
        for op, field in declared.metric_targets
        if op in {"count", "countDistinct", "countMissing"}
    )
    if shape.operation == "count" and not counts_records(request, question) and not declared_count:
        if not metrics:
            request = _aggregate(request, "count")
        else:
            raise PlanMismatch("answer_count", "请按所问记录粒度计数。")
    if shape.operation in {"min", "max", "sum"}:
        if len(shape.fields) == 1 and not metrics:
            request = _aggregate(request, shape.operation, shape.fields[0])
        elif not any(
            m["op"] == shape.operation and (not shape.fields or m.get("field") in shape.fields) for m in metrics
        ):
            raise PlanMismatch("answer_measure", "请按所问字段计算对应的合计、最早或最晚值。")
    if not request.get("metrics") and not request.get("groupBy") and shape.fields:
        request = {**request, "select": list(dict.fromkeys([*shape.fields, *request.get("select", ())]))}
    Query(request)
    return request


def matched_periods(request, periods, question):
    """Compare effective local date predicates to the calendar without exporting their values."""
    if not periods:
        return None
    dataset = request["dataset"]
    scopes = [(dataset, request.get("filters", ()))]
    scopes.extend(
        (DATASETS[dataset].relations[r["relation"]].dataset, r.get("filters", ()))
        for r in request.get("whereRelated", ())
    )
    covered = set()
    seen = False
    for source, filters in scopes:
        expected = _requested_event(source, question)
        dates = [f for f in filters if _temporal(source, f["field"]) and f["op"] not in {"isNull", "notNull"}]
        for field in dict.fromkeys(f["field"] for f in dates):
            if expected and expected != field and len(periods) == 1:
                return False
            seen = True
            applied = [f for f in dates if f["field"] == field]
            matching = []
            for p in periods:
                try:
                    canonical = period_filters(source, field, p)
                except QueryError:
                    continue
                if all(item in applied for item in canonical) and len(applied) == len(canonical):
                    matching.append(p)
                elif (
                    not getattr(p, "bound", None)
                    and p.start == p.end
                    and applied == [{"field": field, "op": "eq", "value": p.start.isoformat()}]
                ):
                    matching.append(p)
            if not matching:
                return False
            if expected is None:
                # A matching calendar boundary alone cannot establish whether the
                # user meant submission, receipt, or last update.
                candidates = [name for name in DATASETS[source].fields if _temporal(source, name)]
                if len(candidates) != 1:
                    return None
            covered.update(matching)
    return set(periods) == covered if seen else None
