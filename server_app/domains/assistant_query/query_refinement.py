"""Translate a model's generic follow-up into a new read of the authenticated previous scope."""

import re

from . import grounding
from .calendar_followup import replacement_literal
from .measure_followup import restated_measure
from .model import QueryError
from .query_continuity import (
    _authorized_scopes,
    _field_kind,
    _month_anchor,
    _predicate_group,
    _stated_boolean,
    _time_fields,
    verified_measure_date,
)

_DATE_CORRECTION = re.compile(
    r"(?P<pause>[，,。；;、？?！!\s]*)(?P<hesitation>(?:[哦噢哎呃啊]?不(?:对|是|不)?|(?:我刚才|刚才|我)?(?:说错|记错|写错|打错|口误)(?:了)?|等等|等一下|算了)[，,、\s]*)?"
    r"(?:(?:时间|期间|日期|月份|时间段|时间范围)(?:请|要|应)?(?:改为|改成|改到|更正为|换成)|"
    r"(?P<change>改(?:为|成|到|查|看|按|一下[，,、]?)?|换(?:成|到|查|看)|更正(?:为|成)|我是(?:想|要)?(?:问|查|看)(?:的)?是?|我指的是|我的意思是|其实(?:是|想查|想看))|"
    r"(?P<contrast>而是|应该是|应是|要的是|(?<!不)是)|(?P<pauseOnly>(?<=，)|(?<=,)))"
    r"\s*(?:(?:只|仅)(?:按|查看|看|查询|查|算|要)|按|查|看)?\s*"
)
_NEGATED_DATE = re.compile(r"(?:并不是|不是|并非|别(?:再)?[查看算]|不[用要必](?:再)?[查看算]|不[查看算])\s*$")
_CORRECTION_DAY = re.compile(r"([0-9一二三四五六七八九十]{1,3}[号日])")
_DATE_YEAR = re.compile(r"年|[0-9]{4}-")
_SEPARATE_EVENT = re.compile(r"(?:预约|登记|接收|到货|采样|检测|复查|入房|进驻|提交|完成|结算|开具|更新|到期)")


def corrected_calendar_question(question, today):
    """Apply an explicit in-turn calendar correction, retaining the subject and non-date predicates."""
    while revised := _replace_corrected_period(question, today):
        question = revised
    return question


def _replace_corrected_period(question, today):
    # A temporal expression might itself be negated. Recognize its calendar
    # span independently while preserving positions in the original question.
    for marker in _DATE_CORRECTION.finditer(question):
        left, right = question[: marker.start()], question[marker.end() :]
        if marker["pauseOnly"] is not None and not marker["hesitation"]:
            continue
        readable = re.sub(r"并不是|不是|并非", lambda m: " " * len(m[0]), left)
        previous = grounding.calendar_periods(readable, today)
        if not previous:
            continue
        old = previous[-1]
        start = left.rfind(old.text)
        if start < 0:
            continue
        negated = _NEGATED_DATE.search(left[:start])
        if marker["contrast"] and not (negated or marker["hesitation"]):
            continue
        explicit_query_change = marker["change"] in ("改查", "改看", "改按", "换查", "换看")
        if not (negated or marker["pause"].strip() or marker["hesitation"] or explicit_query_change):
            # In “日期从上月改到本月的记录” the change itself is the data being sought.
            continue
        old_tail = left[start + len(old.text) :]
        if len(previous) > 1 and old_tail.strip("的 ，,。；;、"):
            # Distinct dates with their own events have no unique replacement target.
            continue
        if old_tail.strip() and not (marker["pause"].strip() or marker["hesitation"] or explicit_query_change):
            continue
        replacement = next(
            (span for span in grounding.calendar_periods(right, today) if right.startswith(span.text)), None
        )
        if replacement:
            literal, size = replacement.text, len(replacement.text)
            # “2024年8月……改看9月” inherits the year explicitly stated in this turn.
            if (
                old.start.year == old.end.year
                and _DATE_YEAR.search(old.text)
                and re.match(r"[0-9一二三四五六七八九十]{1,3}月", literal)
            ):
                literal = f"{old.start.year}年{literal}"
        elif (day := _CORRECTION_DAY.match(right)) and (old.start.year, old.start.month) == (
            old.end.year,
            old.end.month,
        ):
            replacement = grounding.scoped_day_period(day[0], old.start)
            if replacement is None:
                continue
            literal, size = replacement.start.isoformat(), len(day[0])
        else:
            continue
        remainder = right[size:]
        if (
            (event := _SEPARATE_EVENT.match(remainder.lstrip("的在 ")))
            and _SEPARATE_EVENT.search(old_tail)
            and event[0] not in old_tail
        ):
            continue
        # Replace the period at its original grammatical position. A room,
        # person, fee type, output column, etc. between the dates is untouched.
        prefix = left[: negated.start()] if negated else left[:start]
        corrected = prefix + literal + old_tail
        if old_tail.strip("的 ，,。；;、？?！!") and remainder.strip("的 呢吧，,。；;、？?！!"):
            # Both clauses contain business content. Keep the second predicate
            # attached to its subject via a calendar reference, not a second date.
            if remainder.startswith("的"):
                return corrected.rstrip(" ，,。；;、？?！!") + "。只看该期间" + remainder
            if remainder[0] not in " ，,。；;、？?！!":
                return corrected.rstrip(" ，,。；;、？?！!") + "。该期间" + remainder
        return corrected + remainder
    return None


class FollowUpClarification(QueryError):
    """The authenticated previous answer has more than one plausible interpretation."""


def local_date_follow_up(question, periods, *, actor=None, dialogue=None, room_id=None, database_path=None):
    """A short replacement period changes no other part of the previous authorized query."""
    literal = replacement_literal(question, periods)
    if not literal and dialogue and (candidate := restated_measure(question, periods)):
        scopes, catalog = _authorized_scopes(actor, dialogue, room_id, database_path)
        literal = verified_measure_date(candidate, scopes, catalog)
    return {"followUp": {"period": {"text": literal}}, "continuesPrevious": True} if literal else None


_REGROUP = re.compile(
    r"(?:那(?:么)?|再|请)?(?:按(?:照)?|依照|根据|分)(?P<field>[\u3400-\u9fff]{2,14}?)"
    r"(?:来|的)?(?:分组|分别|各自)?(?:列(?:出来|一下|出)?|统计|汇总|比较|对比|看(?:看)?|展示)?"
    r"(?:一下)?[，, ]*(?:分(?:别)?|各自|各组|各)?(?:有|是)?(?P<measure>几条|多少条|几次|多少次|多少钱|多少元|多少)?"
    r"(?:呢|吗|吧)?[?？。！!]*"
)


def requested_group_field(question, spec):
    match = _REGROUP.fullmatch(question.strip())
    if not match:
        return None
    fields = [name for name, f in spec.fields.items() if f.label.endswith(match["field"])]
    return fields[0] if len(fields) == 1 else None


def local_group_follow_up(actor, dialogue, question, *, room_id=None, database_path=None):
    """Change one dimension of a single verified measure. All other turns use the usual planner."""
    match = _REGROUP.fullmatch(question.strip())
    if not match or not dialogue or not dialogue.get("queryToken"):
        return None
    scopes, catalog = _authorized_scopes(actor, dialogue, room_id, database_path)
    # A detail readout can accompany a total, but separate sources or competing
    # totals have no uniquely inherited measure.
    if not scopes or len({s["dataset"] for s in scopes}) != 1 or any(s.get("extreme") for s in scopes):
        return None
    aggregates = [s for s in scopes if s.get("metrics")]
    if len(aggregates) != 1 or len(aggregates[0]["metrics"]) != 1:
        return None
    summary = aggregates[0]
    if any(s.get(key, []) != summary.get(key, []) for s in scopes for key in ("filters", "whereRelated")):
        return None
    spec = catalog[summary["dataset"]]
    # Only visible, unambiguous catalog terms can designate a grouping field.
    # A suffix can be colloquial, e.g. “模块” for the catalog label “相关模块”.
    field = requested_group_field(question, spec)
    if not field:
        return None
    fields = [field]
    metric = summary["metrics"][0]
    unit = match["measure"]
    if unit in ("几条", "多少条", "几次", "多少次") and not (
        metric["op"] == "count" and (not metric.get("field") or metric["field"] in spec.key)
    ):
        return None
    if unit in ("多少钱", "多少元") and not (
        metric["op"] == "sum" and _field_kind(spec, metric["field"], catalog) == "money"
    ):
        return None
    return {
        "continuesPrevious": True,
        "queries": [{"dataset": summary["dataset"], "groupBy": fields, "metrics": [metric]}],
        "answerShape": {"operation": "compare", "groupBy": fields},
    }


def _source_scopes(scopes, dataset):
    if dataset is None:
        names = {scope["dataset"] for scope in scopes}
        if len(names) != 1:
            raise FollowUpClarification("上轮使用了多个业务来源。要继续查看哪一项？")
        dataset = names.pop()
    if not isinstance(dataset, str) or not (matching := [s for s in scopes if s["dataset"] == dataset]):
        raise QueryError("追问的数据来源与上轮不符")
    first = matching[0]
    if any(s.get(key, []) != first.get(key, []) for s in matching for key in ("filters", "whereRelated")):
        raise FollowUpClarification("上轮分别查询了多组条件。要继续查看哪一组？")
    return matching


def _period_field(scope, catalog):
    dataset = scope["dataset"]
    existing = _time_fields(scope, dataset, catalog)
    if len(existing) == 1:
        return existing.pop()
    if not existing:
        # A detail query might have displayed its event date without filtering it.
        event = scope.get("_eventField")
        if event and _field_kind(catalog[dataset], event, catalog) in ("date", "month"):
            return None, dataset, event
        selected = [
            name
            for name in (*scope.get("select", ()), *scope.get("groupBy", ()))
            if _field_kind(catalog[dataset], name, catalog) in ("date", "month")
        ]
        if len(set(selected)) == 1:
            return None, dataset, selected[0]
    raise FollowUpClarification("要按上轮哪一个业务日期筛选？")


def _refine_period(scope, patch, question, catalog, periods):
    relation, dataset, field = _period_field(scope, catalog)
    prior = _predicate_group(scope, relation)
    if len(periods) == 1:
        period = periods[0]
    elif not periods and (anchor := _month_anchor(prior, field)):
        period = grounding.scoped_day_period(question, anchor)
    else:
        period = None
    if period is None:
        raise FollowUpClarification("请确认这次要查的具体月份或起止日期。")
    # Feed only ISO bounds obtained from the user's words and the authorized
    # original month into the DSL. Dates guessed by the model are never executed.
    target = _predicate_group(patch, relation)
    filters = [f for f in target if f["field"] != field or f["op"] in ("isNull", "notNull")] + grounding.period_filters(
        dataset, field, period
    )
    if relation is None:
        patch["filters"] = filters
    else:
        patch["whereRelated"] = [
            {**item, "filters": filters} if item["relation"] == relation else item for item in patch["whereRelated"]
        ]


def _readout(scope, update, question, spec):
    """Replace the presentation only when this turn actually asks for a different readout."""
    patch = {key: value for key, value in scope.items() if not key.startswith("_")}
    if "extreme" in update:
        value = update["extreme"]
        if (
            not isinstance(value, dict)
            or value.keys() != {"field", "op"}
            or not isinstance(value["field"], str)
            or value["op"] not in ("min", "max")
        ):
            raise QueryError("日期排名格式无效")
        patch["extreme"] = value
    for key in ("metrics", "groupBy", "select", "orderBy"):
        if key in update:
            value = update[key]
            if key in ("groupBy", "select") and isinstance(value, str):
                value = [value]
            if not isinstance(value, list) or not value:
                raise QueryError("追问的查询字段无效")
            patch[key] = value
    if not update.keys() & {"select", "groupBy", "metrics"} and re.search(
        r"给我|列出|显示|告诉我|想知道|各自|叫什么", question
    ):
        # The model can encode a status change but omit the explicitly named output.
        # Only use the exact authorized display labels that occur in the question.
        selected = [key for key, field in spec.fields.items() if field.label in question]
        if selected:
            patch["select"] = selected
    aggregate = update.keys() & {"metrics", "groupBy"}
    if aggregate and "select" not in update:
        patch.pop("select", None)
    elif "select" in update or patch.get("select") != scope.get("select"):
        if not aggregate:
            patch.pop("metrics", None)
            patch.pop("groupBy", None)
    if any(scope.get(k) != patch.get(k) for k in ("select", "metrics", "groupBy")):
        for key in ("orderBy", "limit"):
            if key not in update:
                patch.pop(key, None)
    return patch


def _refine_filters(patch, update, spec, question):
    changes = update.get("filters", [])
    if not isinstance(changes, list) or not all(
        isinstance(f, dict) and isinstance(f.get("field"), str) for f in changes
    ):
        raise QueryError("追问的筛选条件格式无效")
    changes = list(changes)
    options = {"dataset", "period", "filters", "select", "metrics", "groupBy", "orderBy", "extreme"}
    for key in update.keys() - options:
        if key not in spec.fields:
            raise QueryError("追问使用了该业务来源没有的字段")
        value = update[key]
        if spec.fields[key].kind == "boolean":
            if type(value) is not bool:
                raise QueryError("追问的状态值格式无效")
        if (
            patch["dataset"] == "placement_tasks"
            and key == "status"
            and value in ("moved", "active")
            and re.search(r"已(?:经)?(?:进驻|入驻|入房)|实际(?:进驻|入驻|入房)", question)
        ):
            value = "active"
            if re.search(r"哪天|哪一天|几号|日期|时间", question):
                patch["select"] = ["actualMoveInDate"]
                for k in ("metrics", "groupBy", "orderBy", "limit"):
                    patch.pop(k, None)
        changes.append({"field": key, "op": "eq", "value": value})
    for condition in changes:
        key = condition["field"]
        if key in spec.fields and spec.fields[key].kind == "boolean" and condition.get("op") == "eq":
            stated = _stated_boolean(key, question)
            if stated is not None and condition.get("value") is not stated:
                raise QueryError("追问中的状态与提问不一致")
    if changes:
        replaced = {item["field"] for item in changes}
        patch["filters"] = [f for f in patch.get("filters", []) if f["field"] not in replaced] + changes
    return patch


def generic_follow_up_queries(
    actor, dialogue, update, question, today, *, room_id=None, database_path=None, periods=()
):
    """Resolve a compact followUp patch against private server-side scopes; no stored values go to the model."""
    if not isinstance(update, dict) or not update or len(update) > 16:
        raise QueryError("请明确本轮对查询的修改")
    if "fields" in update and "select" not in update:
        update = {("select" if k == "fields" else k): v for k, v in update.items()}
    if not dialogue or "queryToken" not in dialogue:
        raise FollowUpClarification("原查询范围不可用，请说明这次要查的对象。")
    scopes, catalog = _authorized_scopes(actor, dialogue, room_id, database_path)
    matching = _source_scopes(scopes, update.get("dataset"))
    if len(matching) > 1:
        # A total and its evidence have the same predicates. Apply the refinement
        # to the requested readout rather than counting summary rows or repeating both.
        wants_details = bool(update.get("select") or re.search(r"明细|名单|单号|批号|姓名|名字|实际是哪天", question))
        shaped = [s for s in matching if bool(s.get("metrics")) != wants_details]
        matching = shaped or matching
        if len(matching) > 1 and any(s != matching[0] for s in matching):
            raise FollowUpClarification("上轮有多个统计口径。要继续看哪一项？")
    scope = matching[0]
    spec = catalog[scope["dataset"]]
    patch = _refine_filters(_readout(scope, update, question, spec), update, spec, question)
    if "period" in update:
        local_periods = periods or grounding.calendar_periods(question, today)
        stated = verified_measure_date(restated_measure(question, local_periods), matching, catalog)
        _refine_period(scope, patch, stated or question, catalog, local_periods)
    return [patch]
