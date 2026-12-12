"""Preserve the user's active question and the clarification being answered."""

import re

from .model import QueryError

MAX_MESSAGE_LENGTH = 500
MAX_HISTORY = 8
CLARIFICATION_FIELDS = frozenset(
    {"scope", "subject", "period", "date", "metric", "source", "room", "record", "status", "module"}
)
_TRANSITIONS = frozenset({"new", "refine", "clarify"})
_CHOICE_LIMIT = 8
_TOPIC_SWITCH = re.compile(
    r"^(?:(?:我们|我想|现在)?(?:换(?:一?个|个新)|切换到(?:一个)?新)(?:话题|问题)|"
    r"另(?:外)?问(?:一?个)(?:新)?问题|(?:重新|再)问(?:一?个)新问题|新话题)"
    r"(?:[\s，,。:：；;！!？?]+|(?=请|帮我|现在|我想|我想知道))"
)


def new_topic_question(question):
    switch = _TOPIC_SWITCH.match(question)
    if not switch:
        return None
    remainder = question[switch.end() :].strip()
    if not remainder or re.match(r"^(?:它们?|他们|这些|上述|上面|刚才|这[条批张笔]|同一[批组])", remainder):
        return None
    return remainder


def read_message(value):
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_MESSAGE_LENGTH:
        raise QueryError(f"每条消息需为 1 至 {MAX_MESSAGE_LENGTH} 个字符")
    return value.strip()


def read_choice_id(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 128 or any(ord(c) < 32 for c in value):
        raise QueryError("助手澄清选项标识无效")
    return value


def _read_pending(value):
    if not isinstance(value, dict) or value.keys() - {"field", "options"}:
        raise QueryError("助手待补条件格式无效")
    field = value.get("field")
    if not isinstance(field, str) or field not in CLARIFICATION_FIELDS:
        raise QueryError("助手待补条件类型无效")
    options = value.get("options", [])
    if not isinstance(options, list) or len(options) > _CHOICE_LIMIT:
        raise QueryError("助手澄清选项格式无效")
    choices = []
    for option in options:
        if not isinstance(option, dict) or option.keys() != {"id", "label"}:
            raise QueryError("助手澄清选项格式无效")
        choices.append({"id": read_choice_id(option["id"]), "label": read_message(option["label"])})
    if len({option["id"] for option in choices}) != len(choices):
        raise QueryError("助手澄清选项重复")
    return {"field": field, **({"options": choices} if choices else {})}


def read_dialogue(value):
    if value is None:
        return None
    if not isinstance(value, dict) or value.keys() - {
        "question",
        "clarification",
        "datasets",
        "queryToken",
        "transition",
        "pending",
    }:
        raise QueryError("助手对话状态格式无效")
    transition = value.get("transition")
    if "transition" in value and (not isinstance(transition, str) or transition not in _TRANSITIONS):
        raise QueryError("助手话题切换标记无效")
    if "queryToken" in value and not (
        isinstance(value["queryToken"], str) and re.fullmatch("[0-9a-f]{32}", value["queryToken"])
    ):
        raise QueryError("助手查询范围标识无效")
    question = read_message(value.get("question"))
    datasets = value.get("datasets", [])
    if (
        not isinstance(datasets, list)
        or len(datasets) > 4
        or any(
            not isinstance(name, str) or not name.isascii() or not name.replace("_", "").isalnum() or len(name) > 64
            for name in datasets
        )
    ):
        raise QueryError("助手对话中的查询类型无效")
    return {
        "question": question,
        **({"clarification": read_message(value["clarification"])} if "clarification" in value else {}),
        **({"datasets": datasets} if datasets else {}),
        **({"queryToken": value["queryToken"]} if "queryToken" in value else {}),
        **({"pending": _read_pending(value["pending"])} if "pending" in value else {}),
    }


def read_question(body):
    if not isinstance(body, dict) or body.keys() - {
        "question",
        "history",
        "context",
        "action",
        "dialogue",
        "roomId",
        "record",
        "arrivalContext",
        "pageSize",
        "clarificationChoice",
    }:
        raise QueryError("助手请求格式无效")
    question = read_message(body.get("question"))
    history = body.get("history", [])
    if not isinstance(history, list) or len(history) > MAX_HISTORY:
        raise QueryError("最多可提供 8 条上下文消息")
    previous_questions = []
    for item in history:
        if (
            not isinstance(item, dict)
            or item.keys() != {"role", "content"}
            or item["role"] not in ("user", "assistant")
        ):
            raise QueryError("助手上下文格式无效")
        content = read_message(item["content"])
        # Only questions go to the model. Assistant answers can contain business data.
        if item["role"] == "user":
            previous_questions.append(content)
    return question, previous_questions, read_dialogue(body.get("dialogue"))


def planner_dialogue(dialogue):
    """Send only conversational text and catalog identifiers to the planner."""
    if not dialogue:
        return None
    return {
        **{key: dialogue[key] for key in ("question", "clarification", "datasets") if key in dialogue},
        **({"pendingField": dialogue["pending"]["field"]} if dialogue.get("pending") else {}),
    }


def scope_hint(scope):
    if scope is None:
        return None
    # Only the unit and time range need values to resolve a follow-up.
    confirmed = [
        label
        for label, value in (
            ("person", scope.person),
            ("personRole", scope.person_role),
            ("group", scope.group),
            ("iacuc", scope.iacuc),
            ("species", scope.species),
            ("source", scope.source),
        )
        if value
    ]
    return {
        "confirmedFields": confirmed,
        **({"countMetric": scope.count_metric} if scope.count_metric else {}),
        **({"feeMetric": scope.fee_metric} if scope.fee_metric else {}),
        **({"species": scope.species} if scope.species else {}),
        **({"months": list(scope.months)} if scope.months else {}),
        **({"ledgerPeriod": scope.ledger_period} if scope.ledger_period else {}),
    }


def with_dialogue(reply, question, previous, *, continues=False):
    token = reply.pop("_queryToken", None)
    root = previous["question"] if continues and previous else question
    datasets = list(dict.fromkeys(item["dataset"] for item in reply["results"]))[:4]
    if not datasets and continues and previous:
        datasets = previous.get("datasets", [])
    details = reply.get("clarification", {})
    clarification = details.get("title")
    if clarification and reply.get("arrivalContext"):
        # The visible title may contain a choice of authorized room names.
        clarification = "请确认本轮入房查询的范围。"
    field = details.get("field")
    pending = {key: details[key] for key in ("field", "options") if key in details} if field else None
    transition = "new"
    if continues and previous:
        transition = "clarify" if clarification or previous.get("clarification") else "refine"
    return {
        **reply,
        "dialogue": {
            "question": root,
            "transition": transition,
            **({"clarification": clarification} if clarification else {}),
            **({"pending": pending} if pending else {}),
            **({"datasets": datasets} if datasets else {}),
            **({"queryToken": token} if token else {}),
            **(
                {"queryToken": previous["queryToken"]}
                if not token and continues and previous and previous.get("queryToken") and "clarification" in reply
                else {}
            ),
        },
    }


def room_choice_question(dialogue, question):
    if (
        dialogue
        and dialogue.get("clarification") == "请确认所需饲养间。"
        and question.strip("。！？，?! ") in {"生物岛", "生物岛设施", "珠江新城", "珠江新城设施"}
    ):
        return dialogue["question"] + "，设施选" + question
    return question


def review_payload(catalog, question, history, dialogue, hint, metadata):
    return {
        "catalog": catalog,
        "question": question,
        "previousQuestions": history,
        "dialogue": {k: v for k, v in (dialogue or {}).items() if k in ("question", "datasets")},
        "contextScope": {
            k: hint[k] for k in ("confirmedFields", "currentRoom", "countMetric", "feeMetric") if k in hint
        },
        "executed": metadata,
    }
