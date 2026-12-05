"""Decide which grounding and evidence checks require model review."""

import re

from .animal_question import is_person_reference, mentioned_species
from .query import DATASETS

_ROW_LABELS = {"name", "displayName", "title", "code", "batchNo", "documentNumber", "number"}
_DETAIL_OUTPUT = re.compile(
    r"(?:给出|列出|附上|告诉我|同时看|还要|以及|并列|(?:^|[，、。；,;]|请|先|再|并|也|还|同时|希望|需要|帮我)显示)"
    r".{0,9}(?:名[字称单]?|单号|批号|编号|标题|代码|状态|日期|部门|金额)"
    r"|(?:分别叫|叫什[么麼]|都有谁|是哪几|分别是(?:谁|哪些))"
)


def count_display_fields(question, request, fields):
    """A row COUNT concerns the source, not a projection of each subject's label.

    Called only after checking that the metric really counts records. Never omit
    a grouping key or a requested list of labels. Other metric fields and related
    paths stay in coverage so that a missing comparison cannot pass as a scalar.
    """
    if _DETAIL_OUTPUT.search(question):
        return fields
    output = set(request.get("groupBy", ()))
    # Identity columns and predicates describe which records contribute. Neither
    # requires a separate list of every subject on a pure count.
    subject = set(DATASETS[request["dataset"]].key) | _ROW_LABELS
    subject.update(f["field"] for f in request.get("filters", ()))
    return [field for field in fields if field in output or field not in subject]


def incomplete_message(reason):
    if reason in {"period", "scope", "resolved_scope", "follow_up_shape", "intent_scope"}:
        return (
            "还没能把这次的查询条件与业务记录对应起来。",
            "日期或筛选范围尚未核实。",
            "可以指定一个日期范围或一个查询对象，再核对这个范围内的结果。",
        )
    if reason in {"source", "measure_grain", "balance_grain", "grain"}:
        return (
            "还没能确认该用哪组记录计算。",
            "数据来源或记录粒度尚未核实。",
            "如果知道对应的业务页面或记录类型，可以直接用它限定查询。",
        )
    if reason in {"unit", "animal_unit", "cage_unit", "answer_count", "answer_measure", "answer_field", "answer_group"}:
        return (
            "还没能核对你要看的指标。",
            "所问的字段、统计方式或单位尚未核实。",
            "可以先查一个指标，并写明要看合计、次数还是明细。",
        )
    return (
        "这次查询还没能核实答案。",
        "查询方案未通过核对。",
        "可以先指定要查的业务记录和一个指标，例如「预约批次有几条」。",
    )


def asks_known_scope(message, grounding, *, field=None):
    asks_date = re.search(
        r"(?:这周|本周|自然周).{0,12}(?:是指|指的是|哪几天|哪一天|从哪)|起止日期|确认.{0,6}日期范围|"
        r"(?:查|看|统计|核对|选择).{0,5}(?:哪一?段时间|哪个时间范围|什么时间范围)",
        message,
    )
    asks_room = re.search(
        r"(?:指的是|编号是|代表).{0,32}(?:伦理|批次|笼架|房间)|哪[个间一]+(?:饲养间|房间)|(?:确认|提供).{0,6}(?:房号|房间号)",
        message,
    )
    return bool(
        (asks_date and grounding.periods)
        or (field == "period" and len(grounding.periods) == 1)
        or ((asks_room or field == "room") and grounding.room_id)
    )


def needs_review(requests, catalog):
    selected = set(catalog["selectedCapabilities"])
    direct_sources = {
        name for group in catalog["capabilities"] if group["id"] in selected for name in group["datasets"]
    }
    return len(requests) > 1 or any(
        q["dataset"] not in direct_sources
        or q.get("filters")
        or q.get("whereRelated")
        or q.get("orderBy")
        or q.get("groupBy")
        or q.get("metrics")
        for q in requests
    )


def loses_fee_species(plan, context, question):
    if not isinstance(plan, dict):
        return False
    previous = (
        context if context and context.kind == "feeding_fee" and plan.get("continuesPrevious") is not False else None
    )
    intent = plan.get("intent")
    subject = intent.get("person") if isinstance(intent, dict) else None
    for person in (subject, previous.person if previous else None):
        if isinstance(person, str) and person:
            question = question.replace(person, "")
    species = mentioned_species(question)
    if isinstance(intent, dict) and intent.get("kind") == "feeding_fee":
        return bool(species and "species" not in intent)
    if previous and isinstance(update := plan.get("followUp"), dict):
        return bool(species - {previous.species} and "species" not in update)
    queries = plan.get("queries")
    return bool(
        (species or (previous and previous.species))
        and isinstance(queries, list)
        and any(isinstance(q, dict) and q.get("dataset") == "feeding_fee_monthly" for q in queries)
    )


def intent_continues(context, intent, question):
    return bool(
        context
        and isinstance(intent, dict)
        and intent.get("kind") == context.kind
        and (
            is_person_reference(intent.get("person"))
            or (
                context.person
                and (
                    intent.get("person") is None
                    or (intent.get("person") == context.person and context.person not in question)
                )
                and bool(intent.keys() & {"species", "feeMetric", "countMetric", "ledgerPeriod", "period"})
            )
        )
    )


def repaired_fee_plan(retry, plan, context, question):
    intent = retry.get("intent") if isinstance(retry, dict) else None
    update = retry.get("followUp") if isinstance(retry, dict) else None
    if (
        (isinstance(intent, dict) and intent.get("kind") == "feeding_fee" and "species" in intent)
        or (
            isinstance(update, dict)
            and context
            and context.kind == "feeding_fee"
            and ("species" in update or context.species)
            and not loses_fee_species(retry, context, question)
        )
        or (isinstance(retry, dict) and "clarification" in retry)
    ):
        return retry
    return {
        "clarification": "请确认要单独核对哪个物种的饲养费。",
        "continuesPrevious": bool(context and plan.get("continuesPrevious") is not False),
    }


def review_confirms_scope(reason, metadata):
    # Review sees schema, never local dates or values. Only an independently
    # established check for every query can override a request to revise.
    check = {"period": "periodMatched", "unit": "unitMatched"}.get(reason)
    return bool(check and all(q.get("answerCoverage", {}).get(check) is True for q in metadata["queries"]))


def bind_correction(plan, correction, dialogue):
    """Carry a scope through a semantic repair unless the first plan explicitly starts a new topic."""
    if not isinstance(plan, dict) or not isinstance(correction, dict):
        return correction
    has_token = dialogue and dialogue.get("queryToken")
    if "continuesPrevious" not in plan and not ("followUp" in plan and has_token):
        return correction
    carry = plan.get("continuesPrevious", True)
    if (
        carry
        and has_token
        and plan.keys() & {"queries", "followUp"}
        and not correction.keys() & {"queries", "followUp", "clarification"}
    ):
        return None
    return {**correction, "continuesPrevious": carry}
