"""Carry a validated generic query's filters to an explicitly linked follow-up."""

import json
import re
from datetime import date, timedelta

from .animal_question import mentioned_species
from .calendar_followup import replacement_literal
from .comparison_measures import describe_key
from .grounding import _requested_event, period_filters, scoped_day_number, scoped_day_period
from .measure_followup import restated_measure
from .model import QueryError
from .paging import read_reference, remember_query
from .query import DATASETS, authorized_snapshot, in_room
from .read_catalog import visible_catalog

_REFINEMENT_LEAD = re.compile(
    r"^(?:(?:还是(?:这个|刚才的|原来的)范围|沿用(?:这个|刚才的|原来的)范围)[，,\s]*|(?:改成|改为|改一下[，,\s]*)?)"
    r"(?:那(?:么)?只|只(?:看|查|要|算|留)|按.{1,10}(?:分组|比较).{0,3}呢|各自|其中|(?:那|改看|换成)(?:最早|最晚|最迟|全部))"
)


def bind_implicit_refinement(plan, dialogue, question):
    """Keep same-source elliptical changes attached to their authenticated previous query."""
    if not isinstance(plan, dict) or not dialogue or not dialogue.get("queryToken"):
        return plan
    if not _REFINEMENT_LEAD.match(question):
        return plan
    # A compact update can only operate on the preceding query. Even an
    # inconsistent new-topic flag must not detach the repair from that scope.
    if "followUp" in plan:
        return {**plan, "continuesPrevious": True}
    if "clarification" in plan:
        return {**plan, "continuesPrevious": True}
    requests = plan.get("queries")
    if (
        not isinstance(requests, list)
        or not requests
        or not all(isinstance(q, dict) and q.get("dataset") in dialogue.get("datasets", ()) for q in requests)
    ):
        if re.match(r"^(?:还是|沿用)(?:这个|刚才的|原来的)范围", question):
            return {
                "clarification": {"field": "scope", "title": "要在上一轮范围内调整哪一项？"},
                "continuesPrevious": True,
            }
        return plan
    return {**plan, "continuesPrevious": True}


_SCOPE_KEYS = ("dataset", "filters", "whereRelated", "groupBy", "metrics", "select", "orderBy", "limit", "extreme")

# User-facing concepts can have multiple field names across business sources.
_CLEAR_TERMS = {
    "species": "物种|动物种类",
    "speciesCode": "物种|动物种类",
    "pi": "项目负责人",
    "owner": "实验负责人",
    "iacuc": "伦理编号|伦理项目|IACUC",
    "roomId": "饲养间|房间",
    "roomName": "饲养间|房间",
    "status": "状态",
    "strain": "品系",
}
_TIME_TERMS = re.compile(
    r"今天|昨天|明天|上旬|中旬|下旬|季度|周|星期|礼拜|去年|今年|明年|上月|本月|下月|个月|[0-9一二两三四五六七八九十]+[年月日号天]|\d{4}-\d{2}"
)
_STATUS_WORDS = {
    "active": r"在用|已(?:经)?(?:进驻|入驻|入房)",
    "pending": r"待分配|待处理|未处理",
    "reserved": r"(?:已)?预留",
    "cancelled": r"(?:已)?取消",
    "in_progress": r"处理中",
    "pending_recheck": r"待复查|等复查",
    "resolved": r"已结案|已解决",
    "ended": r"已结束",
}


def remember_scope(
    actor, requests, *, room_id=None, database_path=None, expected_access=None, question=None, deadline_readout=()
):
    """Remember the verified predicates and presentation; a refinement starts on page one."""
    scopes = []
    for request in requests:
        scope = {key: request[key] for key in _SCOPE_KEYS if request.get(key)}
        if request.get("offset"):
            scope["_hasPageOffset"] = True
        scopes.append(scope)
    if deadline_readout and len(scopes) == 1:
        scopes[0]["_deadlineReadout"] = deadline_readout
    if question:
        for scope in scopes:
            if field := _requested_event(scope["dataset"], question):
                scope["_eventField"] = field
    with authorized_snapshot(actor, database_path=database_path) as (_, _, access):
        if expected_access is not None and access != expected_access:
            raise PermissionError("查询数据范围已变化，请重新提问。")
        return remember_query({"queryScopes": scopes, "roomId": room_id}, access, None, dialogue_scope=True)


def _cleared(field, kind, question):
    leaf = field.rsplit(".", 1)[-1]
    nouns = _CLEAR_TERMS.get(leaf)
    if kind in ("date", "month"):
        nouns = "日期|月份|时间"
    if not nouns:
        return False
    return re.search(rf"(?:(?:全部|所有|不限|忽略|不分)(?:的)?(?:{nouns})|(?:{nouns})(?:都可以|不限))", question, re.I)


def _field_kind(spec, field, catalog):
    *links, leaf = field.split(".")
    for link in links:
        relation = spec.relations.get(link)
        if not relation or relation.many or relation.dataset not in catalog:
            return None
        spec = catalog[relation.dataset]
    if definition := spec.fields.get(leaf):
        return "date" if definition.label.endswith("时间") else definition.kind
    return None


def _explicit_change(field, kind, items, question):
    leaf = field.rsplit(".", 1)[-1]
    if kind in ("date", "month"):
        return bool(_TIME_TERMS.search(question))
    if leaf in ("species", "speciesCode"):
        species = mentioned_species(question)
        if species and all(isinstance(item.get("value"), str) and item["value"] in species for item in items):
            return True
    if leaf == "status":
        # A request to group by status doesn't specify a new status. Verify
        # both the named state and inclusion/exclusion before replacing it.
        for item in items:
            value, op = item.get("value"), item.get("op")
            states = value if isinstance(value, list) and op == "in" else [value]
            if op not in ("eq", "in", "ne") or not states:
                return False
            for state in states:
                if not isinstance(state, str) or not 1 <= len(state) <= 256:
                    return False
                phrase = _STATUS_WORDS.get(state)
                term = rf"(?:{phrase}|{re.escape(state)})" if phrase else re.escape(state)
                excluded = re.search(rf"(?:排除|不含|不看|不包括|除了?)\s*{term}", question, re.I)
                if not re.search(term, question, re.I) or (op == "ne") != bool(excluded):
                    return False
        return True
    if kind == "boolean" and len(items) == 1 and items[0].get("op") == "eq":
        stated = _stated_boolean(leaf, question)
        return stated is not None and items[0].get("value") is stated
    values = []
    for item in items:
        value = item.get("value")
        values.extend(value if isinstance(value, list) else [value])
    return bool(values) and all(isinstance(value, int | str) and str(value) in question for value in values)


# Each matched status phrase is interpreted once; adjacent opposites are a comparison.
_BOOLEAN_TERMS = {
    "active": re.compile(
        r"(?P<on>(?:未|没(?:有)?)(?:被)?(?:停|禁)用|启用|在用)|(?P<off>(?:未|没(?:有)?)启用|(?:停|禁)用)"
    ),
    "completed": re.compile(r"(?P<off>(?:未|没(?:有)?)(?:整批)?完成)|(?P<on>完成)"),
    "available": re.compile(r"(?P<on>(?:未|没(?:有)?)(?:被)?占用|可用|空闲)|(?P<off>不可用|占用|无空闲)"),
}


def _stated_boolean(field, question):
    if pattern := _BOOLEAN_TERMS.get(field):
        values = {m.lastgroup == "on" for m in pattern.finditer(question)}
        if len(values) == 1:
            return values.pop()
    return None


def _filters(previous, current, spec, catalog, question):
    if not isinstance(current, list) or any(
        not isinstance(item, dict) or not isinstance(item.get("field"), str) for item in current
    ):
        raise QueryError("查询筛选条件格式无效")
    merged = list(current)
    for field in dict.fromkeys(item["field"] for item in previous):
        old = [item for item in previous if item["field"] == field]
        new = [item for item in current if item["field"] == field]
        kind = _field_kind(spec, field, catalog)
        if _cleared(field, kind, question):
            merged = [item for item in merged if item["field"] != field]
        elif not new:
            merged.extend(old)
        elif new != old and not _explicit_change(field, kind, new, question):
            if field.rsplit(".", 1)[-1] == "status" and re.search(
                r"分组|分别|各自|各有|按.{1,12}(?:统计|比较)", question
            ):
                merged = [item for item in merged if item["field"] != field] + old
                continue
            # The planner may echo one edge of a previous range. Retain the other edge.
            if all(item in old for item in new):
                merged.extend(item for item in old if item not in new)
            elif not all(item in new for item in old):
                raise QueryError("追问中未指定要更换的筛选范围，请确认本次条件。")
    return merged


def _same_source(scopes, request):
    candidates = [scope for scope in scopes if scope["dataset"] == request["dataset"]]
    if len(candidates) <= 1:
        return candidates[0] if candidates else None
    # Multiple readouts of the same scope (summary plus evidence) are equivalent.
    distinct = [scope for i, scope in enumerate(candidates) if scope not in candidates[:i]]
    if len(distinct) == 1:
        return distinct[0]
    explicit = [
        scope
        for scope in distinct
        if all(scope.get(key, []) == request.get(key, []) for key in ("filters", "whereRelated"))
    ]
    if len(explicit) == 1:
        return explicit[0]
    # Summary and detail plans can have exactly the same filters but different shapes.
    by_shape = [
        scope
        for scope in (explicit or distinct)
        if bool(scope.get("metrics")) == bool(request.get("metrics") or request.get("groupBy"))
    ]
    if len(by_shape) == 1 and all(
        all(scope.get(key, []) == by_shape[0].get(key, []) for key in ("filters", "whereRelated")) for scope in distinct
    ):
        return by_shape[0]
    raise QueryError("上次按多组条件分别查询，请说明要继续查看哪一组。")


def _source_scope(scopes, request, spec):
    same = _same_source(scopes, request)
    if same is not None:
        return same
    # When the new query starts at a child, a unique to-one link to the
    # previous source preserves the meaning of its predicates without fanout.
    if len(scopes) == 1:
        prior = scopes[0]
        links = [name for name, link in spec.relations.items() if not link.many and link.dataset == prior["dataset"]]
        if len(links) == 1 and not prior.get("whereRelated"):
            return {"filters": [{**flt, "field": f"{links[0]}.{flt['field']}"} for flt in prior.get("filters", [])]}
    raise QueryError("上次的筛选范围无法直接用于新的数据来源，请说明这次要查的范围。")


def _time_fields(scope, dataset, catalog):
    groups = [(None, dataset, scope.get("filters", []))]
    for item in scope.get("whereRelated", []):
        if not isinstance(item.get("relation"), str):
            raise QueryError("关联筛选格式无效")
        relation = catalog[dataset].relations.get(item["relation"])
        if relation and relation.dataset in catalog:
            groups.append((item["relation"], relation.dataset, item.get("filters", [])))
    fields = set()
    for relation, name, filters in groups:
        if not isinstance(filters, list):
            raise QueryError("查询日期条件格式无效")
        for item in filters:
            if not isinstance(item, dict) or not isinstance(item.get("field"), str):
                raise QueryError("查询日期条件格式无效")
            if item.get("op") not in ("isNull", "notNull") and _field_kind(catalog[name], item["field"], catalog) in (
                "month",
                "date",
            ):
                fields.add((relation, name, item["field"]))
    return fields


def verified_measure_date(candidate, scopes, catalog):
    if not candidate or len(scopes) != 1:
        return None
    literal, key = candidate
    measure = describe_key(key)
    scope = scopes[0]
    if scope["dataset"] != measure.dataset or scope.get("groupBy") or scope.get("extreme"):
        return None
    metrics = [m for m in scope.get("metrics", ()) if m.get("op") != "countMissing"]
    if len(metrics) != 1:
        return None
    metric = metrics[0]
    if metric.get("op") != ("sum" if measure.field else "count") or metric.get("field") != measure.field:
        return None
    # Also distinguish a dated receipt from a receipt filtered by scheduled
    # placement. The same underlying table can represent several event dates.
    fields = _time_fields(scope, measure.dataset, catalog)
    if fields:
        if fields != {(None, measure.dataset, measure.date_field)}:
            return None
    elif scope.get("_eventField") != measure.date_field:
        return None
    return literal


def _predicate_group(request, relation):
    if relation is None:
        return request.get("filters", [])
    groups = [g for g in request.get("whereRelated", []) if g["relation"] == relation]
    if len(groups) != 1:
        raise QueryError("要更改上轮哪一组关联记录的日期范围？")
    return groups[0].get("filters", [])


def _month_anchor(predicates, field):
    """A day number alone can refer only to a previously bounded single month."""
    lower, upper = [], []
    for item in predicates:
        if item["field"] != field:
            continue
        op, value = item["op"], item.get("value")
        if op == "during" and isinstance(value, list) and len(value) == 2:
            if isinstance(value[0], str):
                lower.append(value[0])
            if isinstance(value[1], str):
                upper.append(value[1])
        elif op == "eq" and isinstance(value, str):
            lower.append(value)
            upper.append(value)
        elif op == "gte" and isinstance(value, str):
            lower.append(value)
        elif op == "lte" and isinstance(value, str):
            upper.append(value)
        elif op == "lt" and isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}(?:-\d{2})?", value):
            try:
                first_excluded = date.fromisoformat(value if len(value) == 10 else value + "-01")
                upper.append((first_excluded - timedelta(days=1)).isoformat())
            except (ValueError, OverflowError):
                return None
    if lower and upper and max(lower)[:7] == min(upper)[:7] and max(lower) <= min(upper):
        try:
            return date.fromisoformat(max(lower)[:7] + "-01")
        except ValueError:
            pass
    return None


def _rebind_period(scope, request, period, catalog):
    dataset = request["dataset"]
    fields = _time_fields(scope, dataset, catalog)
    if not fields:
        return request
    if len(fields) != 1 or _time_fields(request, dataset, catalog) != fields:
        raise QueryError("请确认要更改哪一个业务日期的范围。")
    relation, name, field = fields.pop()

    def rebind(filters):
        return [
            item for item in filters if item["field"] != field or item.get("op") in ("isNull", "notNull")
        ] + period_filters(name, field, period)

    if relation is None:
        return {**request, "filters": rebind(request["filters"])}
    related = request["whereRelated"]
    if sum(item.get("relation") == relation for item in related) != 1:
        raise QueryError("请确认要更改哪一组关联记录的日期范围。")
    return {
        **request,
        "whereRelated": [
            {**item, "filters": rebind(item.get("filters", []))} if item.get("relation") == relation else item
            for item in related
        ],
    }


def _clear_ranking(question):
    if re.search(r"(?:不限(?:定)?|不(?:再)?只(?:看|查)|取消|去掉).{0,5}(?:最[早晚迟]|排名|并列)", question):
        return True
    if re.search(r"最[早晚迟]|并列|其中|这(?:些|几|组)|它们|他们", question):
        return False
    return bool(
        re.search(
            r"(?:改|换)(?:为|成|看|查|回)(?:全部|所有)(?:记录|数据|任务|明细|批次|[？?。！!呢吧]|$)|(?:列出|查看|查)(?:所有|全部)(?:记录|批次|任务|数据)",
            question,
        )
    )


def _inherit_ranking(scope, request, question, clear):
    previous = scope.get("extreme")
    if not previous:
        return request
    if clear:
        return {k: v for k, v in request.items() if k != "extreme"}
    if (
        request.get("groupBy")
        or request.get("metrics")
        or re.search(r"多少(?:条|项|个|笔|批)|(?<!哪)几(?:条|项|个|笔|批)|合计|总共多少", question)
    ):
        raise QueryError("上轮只列出了日期并列的记录。要按原筛选范围重新统计全部记录吗？")
    ranking = previous
    words = re.findall(r"最早|最先|最晚|最迟", question)
    if words:
        if len({"min" if word in ("最早", "最先") else "max" for word in words}) > 1 and not re.search(
            r"(?:改|换)(?:查|看|为|成)", question
        ):
            raise QueryError("要继续看最早还是最晚的并列记录？")
        field = _requested_event(request["dataset"], question) or previous["field"]
        ranking = {"field": field, "op": "min" if words[-1] in ("最早", "最先") else "max"}
    if request.get("orderBy") and re.search(r"排序|升序|降序", question):
        raise QueryError("要继续查看并列记录，还是按新的顺序列出全部记录？")
    # Equal-ranked records use their stable record key for ordering.
    result = {k: v for k, v in request.items() if k != "orderBy"}
    return {**result, "extreme": ranking}


def _merge_request(scopes, request, catalog, question, replacement_room_id, period):
    if (
        not isinstance(request, dict)
        or not isinstance(request.get("dataset"), str)
        or request["dataset"] not in catalog
    ):
        raise QueryError("追问的数据集不可用")
    spec = catalog[request["dataset"]]
    clear_rank = _clear_ranking(question)
    if (
        all(s["dataset"] != request["dataset"] for s in scopes)
        and any(s.get("extreme") for s in scopes)
        and not clear_rank
    ):
        raise QueryError("上轮只列出了日期并列的记录。请确认切换来源后要查的范围。")
    scope = _source_scope(scopes, request, spec)
    request = _inherit_ranking(scope, request, question, clear_rank)
    if not period and scoped_day_number(question) is not None:
        fields = _time_fields(scope, request["dataset"], catalog)
        if len(fields) != 1:
            raise QueryError("请确认这一天所属的月份和业务日期。")
        relation, _, field = fields.pop()
        anchor = _month_anchor(_predicate_group(scope, relation), field)
        period = scoped_day_period(question, anchor) if anchor else None
        if period is None:
            raise QueryError("请确认这一天所属的月份和有效日期。")
    if period:
        # The original date field is bound to locally resolved bounds before the
        # new filters are merged. Natural synonyms need no second lexical check.
        scope = _rebind_period(scope, scope, period, catalog)
    prior_filters = scope.get("filters", [])
    if replacement_room_id:
        # New room is already grounded locally. The caller applies its stable ID after merging.
        field = in_room({"dataset": request["dataset"]}, replacement_room_id)["filters"][0]["field"]
        prior_filters = [item for item in prior_filters if item["field"] != field]
    filters = _filters(prior_filters, request.get("filters", []), spec, catalog, question)
    related = request.get("whereRelated", [])
    if not isinstance(related, list) or any(not isinstance(item, dict) for item in related):
        raise QueryError("关联筛选条件格式无效")
    related = list(related)
    for old in scope.get("whereRelated", []):
        if old in related:
            continue
        matching = [item for item in related if item.get("relation") == old["relation"]]
        if not matching:
            related.append(old)
            continue
        if len(matching) != 1 or sum(item["relation"] == old["relation"] for item in scope["whereRelated"]) != 1:
            raise QueryError("上次对同一来源有多组关联条件，请说明要继续查看哪一组。")
        index = related.index(matching[0])
        target = catalog[spec.relations[old["relation"]].dataset]
        related[index] = {
            **matching[0],
            "filters": _filters(old.get("filters", []), matching[0].get("filters", []), target, catalog, question),
        }
    # A refinement of filters or grouping may omit the previous measure in its plan.
    carry = {}
    if not request.get("select") and not re.search(r"明细|名单|清单|列出|哪些|哪几", question):
        if scope.get("metrics") and not request.get("metrics"):
            carry["metrics"] = scope["metrics"]
        if scope.get("groupBy") and not request.get("groupBy") and not re.search(r"整体|总计|合并|总共|不分", question):
            carry["groupBy"] = scope["groupBy"]
    if not (carry.keys() | request.keys()) & {"metrics", "groupBy", "select"} and scope.get("select"):
        carry["select"] = scope["select"]
    # Sorting (especially top-N) belongs to the previous readout. Alias-based orders
    # cannot be applied to a different aggregation or to a detail projection.
    previous_shape = [scope.get(key, []) for key in ("groupBy", "metrics", "select")]
    next_shape = [request.get(key, carry.get(key, [])) for key in ("groupBy", "metrics", "select")]
    if previous_shape == next_shape:
        for key in ("orderBy", "limit"):
            if key in scope and key not in request:
                carry[key] = scope[key]
    merged = {
        **request,
        **carry,
        **({"filters": filters} if filters or "filters" in request else {}),
        **({"whereRelated": related} if related else {}),
    }
    return _rebind_period(scope, merged, period, catalog) if period else merged


def _authorized_scopes(actor, dialogue, room_id, database_path, *, include_page_constraint=False):
    with authorized_snapshot(actor, database_path=database_path) as (_, _, access):
        reference = read_reference(dialogue["queryToken"], access, dialogue_scope=True)
        saved = json.loads(reference.request_json)
        if saved["roomId"] != room_id and saved["roomId"] is not None:
            raise QueryError("所选饲养间已变化，请选回上次房间或独立发起新查询。")
        scopes = saved["queryScopes"]
        if not include_page_constraint:
            # Ordinary refinement starts on page one. Only a shortcut that
            # requires a complete prior scope checks the former page constraint.
            for scope in scopes:
                scope.pop("_hasPageOffset", None)
        return scopes, visible_catalog(DATASETS, access)


def continue_queries(
    actor, dialogue, requests, question, *, room_id=None, database_path=None, replacement_room_id=None, periods=()
):
    """Inherit prior predicates only after the caller has selected a continuation."""
    if not dialogue or "queryToken" not in dialogue:
        return requests
    scopes, catalog = _authorized_scopes(actor, dialogue, room_id, database_path)
    if not isinstance(requests, list) or not 1 <= len(requests) <= 4:
        raise QueryError("每轮可规划一到四项查询")
    # Only a period-only refinement inherits the event field automatically.
    question = verified_measure_date(restated_measure(question, periods), scopes, catalog) or question
    period = periods[0] if periods and replacement_literal(question, periods) else None
    return [_merge_request(scopes, request, catalog, question, replacement_room_id, period) for request in requests]
