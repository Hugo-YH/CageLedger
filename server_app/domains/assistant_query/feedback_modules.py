"""Resolve free-form feedback module names inside the authorized query transaction."""

import json
import re

from .enum_filters import feedback_choices, module_literal, registered_feedback_module
from .feedback_records import named_module
from .grounding import calendar_periods
from .paging import read_reference, remember_query
from .query import Query


class FeedbackModuleChoice(Exception):
    def __init__(self, reply):
        self.reply = reply


def _module_choices(conn, check, catalog, base, candidates):
    # Keep every account, date, status and related predicate. Ordering exact
    # candidates first verifies a rare name even when there are more than eight names.
    query = Query({**base, "groupBy": ["module"]}, catalog)
    field = query.output["module"][0]
    placeholders = ",".join("?" for _ in candidates)
    sql = (
        f"SELECT {field} FROM ({query.spec.source}) {query.row_scope} GROUP BY {field} "
        f"ORDER BY CASE WHEN {field} IN ({placeholders}) THEN 0 ELSE 1 END, {field} LIMIT ?"
    )
    rows = conn.execute(sql, [*query.params[:-2], *candidates, len(candidates) + 6]).fetchall()
    check()
    return [row[0] for row in rows]


def _previous(dialogue, access, page_room):
    if dialogue and dialogue.get("queryToken"):
        ref = read_reference(dialogue["queryToken"], access, dialogue_scope=True)
        saved = json.loads(ref.request_json)
        if saved.get("roomId") == page_room:
            return [
                f
                for scope in saved.get("queryScopes", ())
                if scope["dataset"] == "feedback"
                for f in scope.get("filters", ())
                if f.get("field") == "module"
            ]
    return []


def feedback_module_guard(question, dialogue, page_room, today):
    """Create a local preflight for natural-language queries; raw DSL semantics stay intact."""
    text = question
    for period in calendar_periods(question, today):
        text = text.replace(period.text, " ")
    literal, named = module_literal(question), named_module(text.strip())
    spoken_codes = {
        code for term, (field, code) in feedback_choices().items() if field == "module" and term in question.casefold()
    }

    def verify(conn, check, access, catalog, queries):
        checked = set()
        previous = None
        for query in queries:
            if query.name != "feedback":
                continue
            request = query.request
            module_filters = [
                f for f in query.filters if f["field"] == "module" and f["op"] in {"eq", "in", "contains", "ne"}
            ]
            if not module_filters or (
                re.search("包含|含有|含字", question) and all(f["op"] == "contains" for f in module_filters)
            ):
                continue
            if previous is None:
                previous = _previous(dialogue, access, page_room)
            choices, unresolved = [], []
            for condition in module_filters:
                values = condition["value"] if condition["op"] == "in" else [condition["value"]]
                if condition in previous and not named:
                    continue
                known = [registered_feedback_module(value) for value in values]
                if named:
                    target = registered_feedback_module(named)
                    if (literal and list(values) == [literal]) or (
                        not literal and target and all(code == target for code in known)
                    ):
                        continue
                elif all(code in spoken_codes for code in known) or all(value == literal for value in values):
                    continue
                choices.extend(values)
                unresolved.append(condition)
            if not unresolved:
                continue
            related = request.get("whereRelated", [])
            # A prior module predicate that is still present is part of the retained scope.
            filters = [f for f in query.filters if f not in unresolved or f in previous]
            base = {"dataset": "feedback", "filters": filters, **({"whereRelated": related} if related else {})}
            key = json.dumps([base, choices], sort_keys=True)
            if key in checked:
                continue
            checked.add(key)
            observed = _module_choices(conn, check, catalog, base, choices)
            if not observed:
                continue
            if all(value in observed and (value == named if named else value in question) for value in choices):
                continue
            title = "请确认反馈模块的登记名称。"
            # Names belong to the UI options only; the planner may receive the clarification title.
            labels = [s for s in observed if isinstance(s, str) and re.fullmatch(r'[^「」“”"‘’\x00-\x1f]{1,70}', s)]
            message = "所选范围内有反馈记录，尚不能把提问中的模块称呼与登记名称对应起来。"
            recover = {
                **base,
                **{
                    k: request[k]
                    for k in ("select", "groupBy", "metrics", "orderBy", "extreme", "limit")
                    if k in request
                },
            }
            token = remember_query({"roomId": page_room, "queryScopes": [recover]}, access, None, dialogue_scope=True)
            reply = {
                "answer": message,
                "clarification": {
                    "title": title,
                    "description": "请选择一个已登记名称，或用引号给出要精确匹配的模块名。",
                    "field": "module",
                },
                "results": [],
                "_queryToken": token,
            }
            if labels:
                reply["followUps"] = [{"label": s, "question": f"模块名完全等于「{s}」"} for s in labels[:6]]
            raise FeedbackModuleChoice(reply)

    return verify
