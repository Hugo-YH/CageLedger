"""Preserve the user's active question and the clarification being answered."""

from .model import QueryError

MAX_MESSAGE_LENGTH = 500


def read_message(value):
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_MESSAGE_LENGTH:
        raise QueryError(f"每条消息需为 1 至 {MAX_MESSAGE_LENGTH} 个字符")
    return value.strip()


def read_dialogue(value):
    if value is None:
        return None
    if not isinstance(value, dict) or value.keys() - {"question", "clarification", "datasets"}:
        raise QueryError("助手对话状态格式无效")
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
    root = previous["question"] if continues and previous else question
    datasets = list(dict.fromkeys(item["dataset"] for item in reply["results"]))[:4]
    if not datasets and continues and previous:
        datasets = previous.get("datasets", [])
    return {
        **reply,
        "dialogue": {
            "question": root,
            **({"clarification": reply["clarification"]["title"]} if reply.get("clarification") else {}),
            **({"datasets": datasets} if datasets else {}),
        },
    }
