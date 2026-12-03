"""Local, auditable period comparisons over a bounded set of business measures."""

import json
import re
from calendar import monthrange
from datetime import date

from .comparison_calendar import (
    align_pair,
    asks_comparison,
    month_phase_windows,
    period_pair,
    prior_period,
    prior_phase_window,
)
from .comparison_measures import DIMS, classify, describe_key, dimension, qualifiers, receipt_units, wants_breakdown
from .comparison_results import collect_period, render, render_single_period
from .grounding import Period, calendar_periods, period_filters, resolve_room
from .model import QueryError, QueryLimitError
from .paging import read_reference, remember_query
from .provenance import catalog_field
from .query import DATASETS, authorized_snapshot
from .query_evidence import _scope_labels
from .query_refinement import requested_group_field
from .read_catalog import visible_catalog


def _clarify(message):
    return {"answer": message, "results": [], "clarification": {"title": message}, "_continues": True}


def _history(dialogue, access, room_id):
    if not dialogue or not dialogue.get("queryToken"):
        return {}
    ref = read_reference(dialogue["queryToken"], access, dialogue_scope=True)
    saved = json.loads(ref.request_json)
    if saved.get("roomId") is not None and saved["roomId"] != room_id:
        raise QueryError("原房间范围已变化，请重新发起比较。")
    return saved


def _scope_period(scope, metric, today):
    filters = [f for f in scope.get("filters", ()) if f["field"] == metric.date_field]
    edges = {}
    for f in filters:
        op, value = f["op"], f.get("value")
        if op == "during" and len(filters) == 1 and all(value):
            return Period("上轮期间", date.fromisoformat(value[0]), date.fromisoformat(value[1]))
        if not isinstance(value, str) or op not in {"eq", "gte", "lte"}:
            return None
        spans = calendar_periods(value, today)
        if len(spans) != 1 or op in edges:
            return None
        if op == "eq" and len(filters) == 1:
            return spans[0]
        edges[op] = spans[0]
    if set(edges) == {"gte", "lte"} and edges["gte"].start <= edges["lte"].end:
        return Period("上轮期间", edges["gte"].start, edges["lte"].end)
    return None


def _previous_period(state, scopes, metric, today):
    if state:
        text, start, end = state["periods"][0]
        return Period(text, date.fromisoformat(start), date.fromisoformat(end))
    if len(scopes) == 1:
        return _scope_period(scopes[0], metric, today)
    return None


def _periods_with_history(question, today, state, scopes, metric, previous_question):
    periods = calendar_periods(question, today)
    if not periods and state:
        if len(state["periods"]) == 2:
            return tuple(Period(p[0], date.fromisoformat(p[1]), date.fromisoformat(p[2])) for p in state["periods"])
        return None
    if not periods and scopes and wants_breakdown(question):
        windows = [_scope_period(s, metric, today) for s in scopes]
        if any(p is None for p in windows):
            return None
        if len(windows) == 1:
            current = windows[0]
            return align_pair(current, prior_period(current), question, today)
        if len(windows) == 2 and windows[0] != windows[1]:
            # Dialogue text helps label direction only after matching both
            # authorized starts. The token remains the source of every bound.
            original = period_pair(previous_question, today)
            if original and {p.start for p in original} == {p.start for p in windows}:
                by_start = {p.start: p for p in windows}
                windows = [by_start[p.start] for p in original]
            else:
                windows.sort(key=lambda p: p.start, reverse=True)
            return align_pair(*windows, question, today)
    if len(periods) == 1 and re.search(r"(?:跟|和|与|比|较|比起)\s*$", question.split(periods[0].text, 1)[0]):
        previous = _previous_period(state, scopes, metric, today)
        if previous and previous.start != periods[0].start:
            return align_pair(previous, periods[0], question, today)
        if not previous:
            return None
    return period_pair(question, today)


def _generic_measure(scope):
    if scope.get("extreme") or scope.get("orderBy") and scope.get("limit"):
        return None
    entries = [m for m in scope.get("metrics", ()) if m.get("op") != "countMissing"]
    if len(entries) != 1 or scope.get("extreme"):
        return None
    m = entries[0]
    for key in (
        "receipt_events",
        "receipt_cages",
        "receipt_animals",
        "service_fees",
        "feeding_payable",
        "feeding_gross",
        "feeding_support",
        "feedback",
        "placement_events",
        "inspection_events",
        "reimbursements",
    ):
        measure = describe_key(key)
        if (
            scope["dataset"] == measure.dataset
            and m.get("field") == measure.field
            and m["op"] == ("sum" if measure.field else "count")
        ):
            filters = [f for f in scope.get("filters", ()) if f["field"] != measure.date_field]
            group_fields = scope.get("groupBy", [])
            group = next((g for g, path in measure.groups.items() if group_fields == [path]), None)
            if group_fields and group is None:
                return None
            return (key,), filters, scope.get("whereRelated", []), group
    return None


def _generic_subject(scopes):
    if not 1 <= len(scopes) <= 2:
        return None
    first = _generic_measure(scopes[0])
    return first if first and all(_generic_measure(s) == first for s in scopes[1:]) else None


def _comparison_scope(dataset, filters, related, room, context):
    labels = [room["name"]] if room else []

    def predicate(source, f):
        known = _scope_labels(source, [f])
        if known and known != ["已选饲养间"]:
            return known
        field = catalog_field(source, f["field"]).label
        op = {
            "person": "包含",
            "contains": "包含",
            "eq": "为",
            "ne": "排除",
            "in": "为",
            "gt": "高于",
            "gte": "不低于",
            "lt": "低于",
            "lte": "不高于",
            "isNull": "未登记",
            "notNull": "已登记",
        }.get(f["op"], "按条件筛选")
        value = f.get("value", "")
        if isinstance(value, list):
            value = "、".join(str(v) for v in value)
        return [f"{field}{op}{value}"]

    for f in filters:
        labels.extend(predicate(dataset, f))
    for link in related:
        child = DATASETS[dataset].relations[link["relation"]].dataset
        labels.append("关联" + DATASETS[child].label)
        for f in link.get("filters", ()):
            labels.extend(predicate(child, f))
    for key, label in (("owner", "实验负责人"), ("iacuc", "IACUC"), ("species", "物种")):
        if context.get(key):
            labels.append(f"{label} {context[key]}")
    return list(dict.fromkeys(labels))


_CARRY = re.compile(
    r"^(?:那(?:么|个)?|同一|还是|再按|照刚才|继续|接着|刚才|上面|之前那|他[的们]|她[的们]|这一组|这位|该组|该项目)"
)


def _context_conditions(context, metric):
    if context is None:
        return [], {}
    pi = metric.groups.get("pi")
    person, group = context.person, context.group
    if person and not context.person_role and not group:
        raise QueryError(f"想继续按「{person}」的项目负责人身份，还是实验负责人身份比较？")
    if metric.dataset == "feeding_fee_monthly":
        filters = [{"field": "pi", "op": "eq", "value": group}] if group else []
        if person and context.person_role != "owner":
            filters.append({"field": "pi", "op": "person", "value": person})
        return filters, {
            "iacuc": context.iacuc,
            "species": context.species,
            "personRole": context.person_role,
            "owner": person if context.person_role == "owner" else None,
        }
    filters = []
    owner = context.person_role == "owner"
    person_field = (
        {"intake_receipts": "batch.owner", "placement_tasks": "batch.owner"}.get(metric.dataset) if owner else pi
    )
    for value, field, op, label in (
        (group, pi, "eq", "项目负责人组合"),
        (person, person_field, "person", "实验负责人" if owner else "项目负责人"),
        (
            context.iacuc,
            {"intake_receipts": "batch.iacuc", "placement_tasks": "iacuc", "technical_service_rows": "sheet.iacuc"}.get(
                metric.dataset
            ),
            "eq",
            "IACUC",
        ),
        (context.species, None, "eq", "按业务口径归类的物种"),
    ):
        if value:
            if not field:
                raise QueryError(
                    f"{metric.title}的来源无法核对上一问的{label}条件（{value}）。请确认这次要比较的范围。"
                )
            filters.append({"field": field, "op": op, "value": value})
    return filters, {}


def comparison_answer(
    actor,
    question,
    today,
    *,
    dialogue=None,
    room_id=None,
    page_room_id=None,
    database_path=None,
    progress=None,
    intent=None,
    context=None,
):
    wants_groups = wants_breakdown(question)
    spoken = classify(question)
    periods = calendar_periods(question, today)
    single = prior_phase_window(question, today)
    if single == ():
        return _clarify("请指定要核对的日期，或确认从期初累计到哪一天。")
    ellipsis = bool(dialogue and dialogue.get("queryToken") and (not spoken or _CARRY.match(question)))
    if not (single or asks_comparison(question) or intent or ellipsis and (wants_groups or periods)):
        return None
    if not spoken and not ellipsis and not intent and not (context and context.kind == "feeding_fee"):
        if re.search("费用|收费", question) and asks_comparison(question):
            return _clarify("想比较饲养费、技术服务费，还是报销单登记金额？")
        return None
    with authorized_snapshot(actor, database_path=database_path) as (conn, check, access):
        catalog = visible_catalog(DATASETS, access)
        if intent is not None and (
            not isinstance(intent, dict)
            or intent.keys() - {"kind", "metric", "breakdown"}
            or intent.get("kind") != "period_comparison"
        ):
            raise QueryError("比较口径格式无效。")
        saved = _history(dialogue, access, page_room_id) if ellipsis else {}
        state = saved.get("comparison", {})
        generic = (
            _generic_subject(saved.get("queryScopes", []))
            if not state and (single or asks_comparison(question) or wants_groups)
            else None
        )
        # A generic date-only follow-up should stay in the ordinary refinement flow.
        if ellipsis and not state and not (generic and (single or asks_comparison(question) or wants_groups)):
            if single:
                return _clarify("要按上轮哪个指标核对这段期间的合计？")
            return None
        keys = spoken or tuple(state.get("metrics", ())) or (generic[0] if generic else ())
        if keys and not spoken and keys[0].startswith("receipt_"):
            keys = receipt_units(question) or keys
        if not keys and context and context.kind == "feeding_fee":
            keys = (
                {"supportAmount": "feeding_support", "grossAmount": "feeding_gross"}.get(
                    context.fee_metric, "feeding_payable"
                ),
            )
        if not keys and intent and isinstance(intent.get("metric"), str) and describe_key(intent["metric"]):
            keys = (intent["metric"],)
        if single and len(keys) > 1 and not receipt_units(question):
            return _clarify("要核对这段期间的实际接收次数、笼数还是只数？")
        if not keys or len(keys) > 3:
            return None
        if intent and (not isinstance(intent.get("metric"), str) or intent["metric"] not in keys):
            raise QueryError("比较指标与用户所问单位不符。")
        metric = describe_key(keys[0])
        previous_keys = state.get("metrics", generic[0] if generic else ())
        if previous_keys and describe_key(previous_keys[0]).dataset != metric.dataset:
            return _clarify("这次提问涉及另一个业务来源，请确认要比较的来源和期间。")
        if metric.dataset not in catalog:
            return _clarify("当前账号可查的数据不足以核实这项比较。")
        scopes = saved.get("queryScopes", [])
        if (
            generic
            and not state
            and not intent
            and not periods
            and requested_group_field(question, catalog[metric.dataset])
        ):
            # An ordinary single-scope total can be regrouped without inventing a comparison period.
            if len({_scope_period(scope, metric, today) for scope in scopes}) <= 1:
                return None
        pair = single or _periods_with_history(
            question, today, state, saved.get("queryScopes", []), metric, (dialogue or {}).get("question", "")
        )
        if pair is None:
            if spoken and re.search(r"截至|截止|统计到|算到", question):
                return _clarify("要从哪个月的月初统计到哪一天，并与哪个月同期比较？两期都需要已经发生的日期。")
            if generic and not periods and wants_groups:
                return _clarify(f"上轮没有可直接对照的两个期间，想比较哪两段时间的{metric.title}？")
            if not periods and spoken and re.search(r"同比|环比|涨了|降了|变多|变少|增幅", question):
                return _clarify(f"想比较哪两个期间的{metric.title}？")
            return None
        month_only = metric.dataset == "billing_reimbursement_forms" and any(
            p.start.day != 1 or p.end.day != monthrange(p.end.year, p.end.month)[1] for p in pair
        )
        if month_only:
            if single:
                return _clarify("报销单只登记结算月份，无法核实所问日期内的部分月金额。要查看整月登记金额吗？")
            if month_phase_windows(question, today) or re.search(r"截至|截止|统计到|算到", question):
                return _clarify(
                    "报销单只登记结算月份，无法核实各月指定截止日前的差额。要比较这两个月的整月登记金额吗？"
                )
            if not all("月" in p.text or p.start.day == 1 and p.start.month == p.end.month for p in pair):
                return _clarify("报销单登记只有结算月份，想核对哪两个月的已登记金额？")
            pair = tuple(
                Period(p.text, p.start.replace(day=1), p.end.replace(day=monthrange(p.end.year, p.end.month)[1]))
                for p in pair
            )
        inherited = context if not state and (not spoken or _CARRY.match(question)) else None
        prior_room = inherited.room_id or inherited.spoken_room_id if inherited else None
        if room_id and prior_room and prior_room != room_id:
            return _clarify("所选房间与上轮不同，请确认本次比较的饲养间。")
        room_key = room_id or state.get("room") or prior_room
        room = None
        if room_key:
            resolved = resolve_room(conn, access, "", room_id=room_key)
            if resolved.id != room_key:
                raise QueryError("当前房间范围已变化，请重新选择。")
            room = {"id": resolved.id, "name": resolved.name}
        new_filters = qualifiers(
            question,
            today,
            metric,
            room_name=room["name"] if room else None,
            grounded_subject=bool(spoken or generic or state or context and context.kind == "feeding_fee"),
        )
        if new_filters is None:
            if single:
                return _clarify("已确定所问日期，请确认这项合计要限定的业务对象或状态。")
            if intent:
                return _clarify("这项比较还需确认筛选条件。请说明要限定的对象或状态。")
            return None
        filters = list(state.get("filters", generic[1] if generic else []))
        related = state.get("whereRelated", generic[2] if generic else [])
        try:
            context_filters, ctx = _context_conditions(inherited, metric)
        except QueryError as exc:
            return _clarify(str(exc))
        for f in [*context_filters, *new_filters]:
            if any(old["field"] == f["field"] and old != f for old in filters):
                return _clarify("两轮给出的对象条件不同，想按哪个对象比较？")
            if f not in filters:
                filters.append(f)
        ctx = state.get("feeContext", ctx)
        group = dimension(question, metric.groups)
        if group == "":
            return _clarify("此来源支持按" + "、".join(DIMS[g] for g in metric.groups) + "分解。要按哪项比较？")
        proposed = intent.get("breakdown") if intent else None
        if proposed is not None and (
            not isinstance(proposed, str) or proposed not in metric.groups or group and group != proposed
        ):
            raise QueryError("比较分组与可核对的业务维度不符。")
        if wants_groups or group:
            suggested = "room" if room and metric.dataset == "intake_receipts" else next(iter(metric.groups))
            group = group or proposed or state.get("group") or (generic[3] if generic else None) or suggested
        elif ellipsis and not single:
            group = state.get("group")
        if progress:
            progress("read_business_data", "核实所选期间的业务记录")
        try:
            sides = [
                collect_period(
                    conn,
                    check,
                    access,
                    catalog,
                    keys,
                    p,
                    filters,
                    related,
                    group,
                    room,
                    ctx,
                    include_month_context=not single,
                )
                for p in pair
            ]
        except QueryLimitError:
            raise
        except QueryError as exc:
            return _clarify(str(exc))
        labels = _comparison_scope(metric.dataset, filters, related, room, ctx)
        reply = (
            render_single_period(keys, single[0], sides[0], labels)
            if single
            else render(question, keys, pair, sides, group, scope_labels=labels)
        )
        if month_only:
            reply["answer"] = "按结算月份已登记的整月单据核对，" + reply["answer"]
            reply["evidence"]["basis"] = "来源仅登记结算月份，按所列整月的已登记单据比较，无法拆至同一日。"
        state = {
            "metrics": keys,
            "periods": [(p.text, p.start.isoformat(), p.end.isoformat()) for p in pair],
            "group": group,
            "room": room_key,
            "filters": filters,
            "whereRelated": related,
            "feeContext": ctx,
        }
        scopes = []
        for p in pair:
            # Only a query reproducible through the generic DSL may become an
            # ordinary follow-up. Attributed room totals and partial-month fees
            # need this dedicated comparison context.
            if room_key or len(keys) != 1 or metric.dataset == "feeding_fee_monthly":
                break
            try:
                dates = period_filters(metric.dataset, metric.date_field, p)
            except QueryError:
                break
            scopes.append(
                {
                    "dataset": metric.dataset,
                    "filters": [*filters, *dates],
                    "metrics": [
                        {"op": "sum", "field": metric.field, "as": "value"}
                        if metric.field
                        else {"op": "count", "as": "value"}
                    ],
                    **({"whereRelated": related} if related else {}),
                }
            )
        reply["_queryToken"] = remember_query(
            {"roomId": page_room_id, "comparison": state, "queryScopes": scopes}, access, None, dialogue_scope=True
        )
        reply["_continues"] = bool(ellipsis or inherited)
        if inherited:
            reply["evidence"]["scopeLabels"][:0] = list(
                dict.fromkeys(v for v in (inherited.person, inherited.group, inherited.iacuc, inherited.species) if v)
            )
        return reply
