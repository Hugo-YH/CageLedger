"""Score ordered synthetic assistant turns using the normal ask entry point."""

import re
from collections import Counter
from contextlib import nullcontext
from unittest.mock import patch


def _facts_match(fact, results):
    for result in results:
        if result["dataset"] != fact.dataset or result.get("nextOffset") is not None:
            continue
        columns = {column["key"]: column["type"] for column in result["columns"]}
        numeric = [key for key, kind in columns.items() if kind == "integer" and key not in fact.columns]
        if None in fact.columns and len(numeric) != 1:
            continue
        keys = [key if key is not None else numeric[0] for key in fact.columns]
        if all(key in columns for key in keys):
            values = Counter(tuple(row.get(key) for key in keys) for row in result["rows"])
            if values == Counter(fact.rows):
                return True
    return False


def _scope_matches(fact, dialogue, actor, db):
    from server_app.domains.assistant_query.model import QueryError
    from server_app.domains.assistant_query.paging import PageExpired
    from server_app.domains.assistant_query.query_continuity import _authorized_scopes

    if not dialogue.get("queryToken"):
        return False
    try:
        scopes, _ = _authorized_scopes(actor, dialogue, None, db)
    except (PageExpired, PermissionError, QueryError):
        return False
    expected = Counter((field, "eq", value) for field, value in fact.filters)
    return any(
        scope["dataset"] == fact.dataset
        and not scope.get("whereRelated")
        and len(scope.get("filters", ())) == len(fact.filters)
        and Counter(
            (item["field"], item["op"], item["value"]) for item in scope.get("filters", ()) if item["op"] == "eq"
        )
        == expected
        for scope in scopes
    )


def _answer_unit_matches(fact, answer):
    if not fact.unit:
        return True
    value = fact.rows[0][-1]
    text = answer.get("answer", "")
    items = (answer.get("evidence") or {}).get("items", ())
    return re.search(rf"(?<![\d.]){value}\s*{fact.unit}", text) and any(item["unit"] == fact.unit for item in items)


def _run_transcript(case, turns, db, *, live):
    from scripts.evaluate_assistant import measured_ask
    from server_app.domains.assistant_query import conversation
    from tests.assistant_acceptance_corpus import ADMIN
    from tests.assistant_transcript_corpus import TODAY

    dialogue, context, record = None, None, None
    history, rows = [], []
    for index, turn in enumerate(turns, 1):
        body = {
            "question": turn.question,
            "history": history[-4:],
            **({"dialogue": dialogue} if dialogue else {}),
            **({"context": context} if context else {}),
            **({"record": record} if record else {}),
        }
        planner = (
            patch.object(conversation, "_plan", return_value=turn.plan)
            if turn.plan is not None
            else patch.object(conversation, "_plan", side_effect=RuntimeError("ExpectedLocalPlan"))
        )
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "ASSISTANT_SMART_QUERY", True),
            nullcontext() if live else planner,
            nullcontext() if live else patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            answer, error, measurements, seconds = measured_ask(ADMIN, body, db)
        answer = answer or {}
        dialogue = answer.get("dialogue") or {}
        context = answer.get("context")
        refs = [result["reference"] for result in answer.get("results", ()) if result.get("reference")]
        record = {"token": refs[0]} if len(refs) == 1 else None
        if dialogue.get("transition") == "new":
            history = []
        history.append({"role": "user", "content": turn.question})

        clarification = answer.get("clarification")
        unnecessary = bool(clarification and turn.fact)
        transition_ok = dialogue.get("transition") == turn.transition
        correct_fact = bool(
            turn.fact
            and not clarification
            and _facts_match(turn.fact, answer.get("results", ()))
            and _answer_unit_matches(turn.fact, answer)
        )
        correct_scope = bool(turn.fact and _scope_matches(turn.fact, dialogue, ADMIN, db))
        resolved = bool(correct_fact and correct_scope)
        if turn.fact:
            clarification_ok = not clarification
        else:
            clarification_ok = bool(
                clarification and (dialogue.get("pending") or {}).get("field") == turn.missing_field
            )
        rows.append(
            {
                "case": case,
                "turn": index,
                "transition": dialogue.get("transition"),
                "expectedTransition": turn.transition,
                "transitionCorrect": transition_ok,
                "scopeEligible": bool(turn.fact and turn.transition != "new"),
                "scopeCorrect": correct_scope,
                "answerable": bool(turn.fact),
                "resolved": resolved,
                "unnecessaryClarification": unnecessary,
                "clarificationCorrect": clarification_ok,
                "passed": not error and transition_ok and clarification_ok and (resolved if turn.fact else True),
                "error": error,
                "calls": len(measurements.network),
                "seconds": seconds,
            }
        )
    return rows


def run_transcripts(db, *, live, report):
    from tests.assistant_transcript_corpus import TRANSCRIPTS

    rows = []
    passed_cases = 0
    for case, turns in TRANSCRIPTS.items():
        scored = _run_transcript(case, turns, db, live=live)
        for row in scored:
            report({"mode": "live" if live else "simulated", **row})
        passed_cases += all(row["passed"] for row in scored)
        rows.extend(scored)
    scope_turns = [row for row in rows if row["scopeEligible"]]
    return {
        "passedTranscripts": passed_cases,
        "totalTranscripts": len(TRANSCRIPTS),
        "turns": len(rows),
        "scopeContinuity": {"correct": sum(row["scopeCorrect"] for row in scope_turns), "total": len(scope_turns)},
        "topicTransitions": {"correct": sum(row["transitionCorrect"] for row in rows), "total": len(rows)},
        "unnecessaryClarifications": sum(row["unnecessaryClarification"] for row in rows),
        "oneTurnResolution": {
            "correct": sum(row["resolved"] for row in rows),
            "total": sum(row["answerable"] for row in rows),
        },
        "gatePassed": passed_cases == len(TRANSCRIPTS),
    }
