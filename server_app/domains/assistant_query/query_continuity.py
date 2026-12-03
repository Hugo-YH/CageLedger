"""Carry a validated generic query's filters to an explicitly linked follow-up."""

import json
import re

from .animal_question import mentioned_species
from .grounding import period_filters
from .model import QueryError
from .paging import read_reference, remember_query
from .query import DATASETS, authorized_snapshot, in_room
from .read_catalog import visible_catalog

_SCOPE_KEYS = ("dataset", "filters", "whereRelated", "groupBy", "metrics")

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
    r"今天|昨天|明天|上旬|中旬|下旬|季度|周|星期|礼拜|去年|今年|明年|上月|本月|下月|个月|\d+[年月日天]|\d{4}-\d{2}"
)
_STATUS_TERMS = re.compile(r"状态|已入|未入|待入|进驻|入驻|占用|预留|空闲|在用|取消|完成|处理中|未处理|已处理")


def remember_scope(actor, requests, *, room_id=None, database_path=None, expected_access=None):
    """Return an opaque handle for the server-side predicates of a successful read."""
    scopes = [{key: request[key] for key in _SCOPE_KEYS if request.get(key)} for request in requests]
    with authorized_snapshot(actor, database_path=database_path) as (_, _, access):
        if expected_access is not None and access != expected_access:
            raise PermissionError("查询数据范围已变化，请重新提问。")
        if not room_id and not any(scope.keys() - {"dataset"} for scope in scopes):
            return None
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
    if leaf == "status" and _STATUS_TERMS.search(question):
        return True
    values = []
    for item in items:
        value = item.get("value")
        values.extend(value if isinstance(value, list) else [value])
    return bool(values) and all(isinstance(value, int | str) and str(value) in question for value in values)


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
            {**item, "filters": rebind(item["filters"])} if item.get("relation") == relation else item
            for item in related
        ],
    }


def _merge_request(scopes, request, catalog, question, replacement_room_id, period):
    if (
        not isinstance(request, dict)
        or not isinstance(request.get("dataset"), str)
        or request["dataset"] not in catalog
    ):
        raise QueryError("追问的数据集不可用")
    spec = catalog[request["dataset"]]
    scope = _source_scope(scopes, request, spec)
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
    merged = {
        **request,
        **carry,
        **({"filters": filters} if filters or "filters" in request else {}),
        **({"whereRelated": related} if related else {}),
    }
    return _rebind_period(scope, merged, period, catalog) if period else merged


def continue_queries(
    actor, dialogue, requests, question, *, room_id=None, database_path=None, replacement_room_id=None, periods=()
):
    """Inherit prior predicates only after the caller has selected a continuation."""
    if not dialogue or "queryToken" not in dialogue:
        return requests
    with authorized_snapshot(actor, database_path=database_path) as (_, _, access):
        reference = read_reference(dialogue["queryToken"], access, dialogue_scope=True)
        saved = json.loads(reference.request_json)
        if saved["roomId"] != room_id and saved["roomId"] is not None:
            raise QueryError("所选饲养间已变化，请选回上次房间或独立发起新查询。")
        if not isinstance(requests, list) or not 1 <= len(requests) <= 4:
            raise QueryError("每轮可规划一到四项查询")
        catalog = visible_catalog(DATASETS, access)
        # Only a period-only refinement inherits the event field automatically.
        period = None
        if len(periods) == 1 and re.fullmatch(
            rf"(?:那(?:么)?|如果)?(?:换成|换到|换|改成|改到|查|看)?\s*{re.escape(periods[0].text)}\s*(?:的)?(?:呢|吧|怎么样)?[？?。！!]*",
            question.strip(),
        ):
            period = periods[0]
        return [
            _merge_request(saved["queryScopes"], request, catalog, question, replacement_room_id, period)
            for request in requests
        ]
