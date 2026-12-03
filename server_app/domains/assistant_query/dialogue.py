"""Preserve the user's active question and the clarification being answered."""

import re

from .model import QueryError

MAX_MESSAGE_LENGTH = 500


def read_message(value):
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_MESSAGE_LENGTH:
        raise QueryError(f"每条消息需为 1 至 {MAX_MESSAGE_LENGTH} 个字符")
    return value.strip()


def read_dialogue(value):
    if value is None:
        return None
    if not isinstance(value, dict) or value.keys() - {"question", "clarification", "datasets", "queryToken"}:
        raise QueryError("助手对话状态格式无效")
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
    }


def planner_dialogue(dialogue):
    """Send only conversational text and catalog identifiers to the planner."""
    if not dialogue:
        return None
    return {key: dialogue[key] for key in ("question", "clarification", "datasets") if key in dialogue}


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
    root = previous["question"] if continues and previous else question
    datasets = list(dict.fromkeys(item["dataset"] for item in reply["results"]))[:4]
    if not datasets and continues and previous:
        datasets = previous.get("datasets", [])
    clarification = reply.get("clarification", {}).get("title")
    if clarification and reply.get("arrivalContext"):
        # The visible title may contain a choice of authorized room names.
        clarification = "请确认本轮入房查询的范围。"
    return {
        **reply,
        "dialogue": {
            "question": root,
            **({"clarification": clarification} if clarification else {}),
            **({"datasets": datasets} if datasets else {}),
            **(
                {"queryToken": previous["queryToken"]}
                if continues and previous and previous.get("queryToken") and "clarification" in reply
                else {}
            ),
        },
    }
