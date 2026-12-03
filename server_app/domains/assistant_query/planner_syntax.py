"""Translate unambiguous model-output spellings into the existing read-only DSL."""

import hashlib
import re

from .grounding import _field

_LOCAL_ALIAS = re.compile(r"(?=[\w]*[\u3400-\u9fff])[A-Za-z0-9_\u3400-\u9fff]{1,64}")


def _alias(name):
    if isinstance(name, str) and _LOCAL_ALIAS.fullmatch(name):
        return "metric_" + hashlib.sha256(name.encode()).hexdigest()[:16]
    return name


def _shape(item, aliases):
    if not isinstance(item, dict) or not isinstance(item.get("fields"), list):
        return item
    return {**item, "fields": [aliases.get(f, f) if isinstance(f, str) else f for f in item["fields"]]}


def _bounds(dataset, cond):
    if not isinstance(cond, dict) or set(cond) != {"field", "op", "value"} or cond["op"] not in ("between", "during"):
        return [cond]
    if not isinstance(dataset, str) or not isinstance(cond["field"], str):
        return [cond]
    field = _field(dataset, cond["field"])
    if not field or (field.kind not in {"date", "month"} and not field.label.endswith("时间")):
        return [cond]
    pair = cond["value"]
    if isinstance(pair, dict):
        for start, end in (("start", "end"), ("from", "to")):
            if set(pair) == {start, end}:
                pair = [pair[start], pair[end]]
                break
    if not isinstance(pair, list) or len(pair) != 2 or not all(v is None or isinstance(v, str) for v in pair):
        return [cond]
    if cond["op"] == "between" and None in pair:
        return [cond]
    if field.kind == "month":
        if not all(re.fullmatch(r"\d{4}-(?:0[1-9]|1[0-2])", v or "") for v in pair) or pair[0] > pair[1]:
            return [cond]
        return [{**cond, "op": op, "value": v} for op, v in zip(("gte", "lte"), pair, strict=True)]
    return [{**cond, "op": "during", "value": pair}]


def planner_syntax(plan):
    queries = plan.get("queries")
    if not isinstance(queries, list) or not 1 <= len(queries) <= 4 or not all(isinstance(q, dict) for q in queries):
        return plan
    result = []
    all_aliases = {}
    for request in queries:
        q = dict(request)
        if q.get("select") == [] and (q.get("metrics") or q.get("groupBy")):
            q.pop("select")
        metrics = q.get("metrics")
        aliases = {}
        if isinstance(metrics, list) and all(isinstance(m, dict) and isinstance(m.get("as"), str) for m in metrics):
            aliases = {m["as"]: _alias(m["as"]) for m in metrics if _alias(m["as"]) != m["as"]}
            if aliases:
                q["metrics"] = [{**m, "as": aliases.get(m["as"], m["as"])} for m in metrics]
                if isinstance(q.get("orderBy"), list):
                    q["orderBy"] = [
                        {**o, "field": aliases.get(o["field"], o["field"])}
                        if isinstance(o, dict) and isinstance(o.get("field"), str)
                        else o
                        for o in q["orderBy"]
                    ]
                all_aliases.update(aliases)
        if isinstance(q.get("filters"), list):
            q["filters"] = [c for f in q["filters"] for c in _bounds(q.get("dataset"), f)]
        if "answerShape" in q:
            q["answerShape"] = _shape(q["answerShape"], aliases)
        result.append(q)
    parsed = {**plan, "queries": result}
    if "answerShape" in parsed:
        parsed["answerShape"] = _shape(parsed["answerShape"], all_aliases)
    return parsed
