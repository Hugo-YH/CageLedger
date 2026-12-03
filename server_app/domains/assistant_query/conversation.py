"""Translate natural-language questions into bounded business queries."""

import json
import re
from dataclasses import replace
from threading import BoundedSemaphore

from server_app.config import ASSISTANT_SMART_QUERY, DEEPSEEK_API_KEY
from server_app.runtime_logging import emit_event
from server_app.services.ai import deepseek_chat_json

from .animal_question import (
    explicit_count_metric,
    explicit_person_role,
    explicit_person_roles,
    inherit_headcount_subject,
    is_person_reference,
    mentioned_species,
    recognize_headcount,
    selected_count_metric,
)
from .answers import business_answer, clarify_scope
from .capabilities import mentions_business_topic, planner_catalog
from .dialogue import MAX_MESSAGE_LENGTH, planner_dialogue, read_dialogue, read_message, scope_hint, with_dialogue
from .grounding import ground_question
from .intent import (
    Clarification,
    Scope,
    business_today,
    follow_up,
    planned_follow_up,
    planned_scope,
    read_context,
    resume_intent,
    text_follow_up,
)
from .model import QueryError, QueryLimitError
from .operational_questions import operational_answer
from .paging import PageExpired
from .planner_prompts import PLANNER, REVIEWER, SMART_PLANNER
from .query import authorize_use, authorized_snapshot, describe_catalog, in_room, run_queries
from .query_continuity import continue_queries, remember_scope
from .query_evidence import PlanMismatch, prepare_queries, public_results, query_outcome
from .references import read_focus, record_answer
from .room_arrivals import room_arrival_answer
from .settings import require_account

MAX_HISTORY = 8
PLANNING_SLOTS = BoundedSemaphore(2)
_REVIEW_REASONS = {"source", "unit", "period", "scope", "grain"}


class _Repair(Exception):
    def __init__(self, code, plan=None):
        self.code, self.plan = code, plan


class AssistantModelError(RuntimeError):
    """The configured model could not produce a readable query plan."""


class AssistantUnavailable(AssistantModelError):
    """Natural-language planning is unavailable or busy."""


def _question(body):
    if not isinstance(body, dict) or body.keys() - {
        "question",
        "history",
        "context",
        "action",
        "dialogue",
        "roomId",
        "record",
        "arrivalContext",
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


def _plan(catalog, question, history, context_kind=None, dialogue=None, context_scope=None):
    prompt = {
        "date": catalog.get("businessDate") or business_today().isoformat(),
        "catalog": {k: v for k, v in catalog.items() if k != "businessDate"},
        "previousQuestions": history,
        "question": question,
        **({"contextKind": context_kind} if context_kind else {}),
        **({"contextScope": context_scope} if context_scope else {}),
        **({"dialogue": dialogue} if dialogue else {}),
    }
    return _call_model(PLANNER + (SMART_PLANNER if ASSISTANT_SMART_QUERY else ""), prompt)


def _call_model(system, prompt):
    if not DEEPSEEK_API_KEY:
        raise AssistantUnavailable("尚未配置 DeepSeek，暂时无法解析自然语言问题")
    if not PLANNING_SLOTS.acquire(blocking=False):
        raise AssistantUnavailable("助手当前繁忙，请稍后重试")
    try:
        plan, _usage = deepseek_chat_json(
            system,
            json.dumps(prompt, ensure_ascii=False, separators=(",", ":")),
            sensitive_input=True,
            max_tokens=4096,
        )
        return plan
    except (ValueError, OSError) as exc:
        raise AssistantModelError("暂时无法从模型取得查询，请稍后重试") from exc
    finally:
        PLANNING_SLOTS.release()


def _review(catalog, question, history, dialogue, hint, metadata):
    return _call_model(
        SMART_PLANNER + REVIEWER,
        {
            "catalog": catalog,
            "question": question,
            "previousQuestions": history,
            "dialogue": {k: v for k, v in (dialogue or {}).items() if k in ("question", "datasets")},
            "contextScope": {k: v for k, v in hint.items() if k != "resultPage"},
            "executed": metadata,
        },
    )


def _asks_known_scope(message, grounding):
    asks_date = re.search(
        r"(?:这周|本周|自然周).{0,12}(?:是指|指的是|哪几天|哪一天|从哪)|起止日期|确认.{0,6}日期范围", message
    )
    asks_room = re.search(
        r"(?:指的是|编号是|代表).{0,32}(?:伦理|批次|笼架|房间)|哪[个间一]+(?:饲养间|房间)|(?:确认|提供).{0,6}(?:房号|房间号)",
        message,
    )
    return bool((asks_date and grounding.hints.get("calendarPeriods")) or (asks_room and grounding.room_id))


def _needs_review(requests, catalog):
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


def _answer(results):
    for result in results:
        rows = result["rows"]
        if len(rows) != 1 or result["nextOffset"] is not None:
            continue
        if (
            result["dataset"] == "occupancies"
            and all(type(rows[0].get(key)) in (int, float) for key in ("activeCages", "missingCages"))
            and (rows[0].get("recordedAnimals") is None or type(rows[0]["recordedAnimals"]) in (int, float))
        ):
            row = rows[0]
            if not row["activeCages"]:
                return "没有查到符合条件的在用笼位。"
            if row.get("recordedAnimals") is None:
                return f"查到 {row['activeCages']} 个在用笼位，动物只数尚未登记。"
            summary = f"系统登记 {row['recordedAnimals']} 只动物，分布在 {row['activeCages']} 个在用笼位。"
            if row.get("pi"):
                summary = f"负责人 {row['pi']}。{summary}"
            return summary + (f"其中 {row['missingCages']} 个笼位未填只数。" if row["missingCages"] else "")
        if (
            result["dataset"] == "feeding_fee_monthly"
            and {"grossTotal", "supportTotal", "payableTotal"} <= rows[0].keys()
        ):
            row = rows[0]
            if all(type(row[key]) in (int, float) for key in ("grossTotal", "supportTotal", "payableTotal")):
                return (
                    f"产生饲养费 ¥{row['grossTotal']:,.2f}，"
                    f"单位支持 ¥{row['supportTotal']:,.2f}，应缴 ¥{row['payableTotal']:,.2f}。"
                )
            return "金额有缺项，请查看逐月状态和账单来源。"
    if not any(result["rows"] for result in results):
        return "没有查到符合条件的记录。"
    return "查询结果如下。"


def _loses_fee_species(plan, context, question):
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


def ask(actor, body, *, refresh_actor=None, database_path=None, progress=None):
    require_account(actor)
    question, history, dialogue = _question(body)
    today = business_today()
    context = read_context(body.get("context"), today)
    page_room_id, record = body.get("roomId"), body.get("record")
    room_id = page_room_id
    arrival_context = body.get("arrivalContext")
    focus = read_focus(actor, room_id, record, database_path) if room_id is not None or record is not None else {}
    pinned = record is not None and "row" in record

    def complete(reply, *, continues=False):
        return with_dialogue(reply, question, dialogue, continues=continues)

    def clarify(message, scope=None, *, continues=False):
        authorize_use(actor, database_path=database_path)
        return complete(clarify_scope(scope, message), continues=continues)

    def answer_scope(scope, *, continues=False):
        if scope.kind == "feeding_fee" and scope.fee_metric is None:
            metrics = {
                metric
                for term, metric in (("应缴", "payableAmount"), ("单位支持", "supportAmount"), ("产生", "grossAmount"))
                if term in question
            }
            if len(metrics) == 1:
                metric = metrics.pop()
                if metric != "grossAmount":
                    scope = replace(scope, fee_metric=metric)
        reply = business_answer(actor, scope, today, database_path=database_path, progress=progress, room_id=room_id)
        return complete(reply, continues=continues)

    if progress is not None:
        authorize_use(actor, database_path=database_path)
        progress("resolve_question", "识别提问与查询范围")
    grounding = None
    if ASSISTANT_SMART_QUERY and not pinned and "action" not in body:
        arrival = room_arrival_answer(
            actor,
            question,
            today,
            arrival_context=arrival_context,
            room_id=page_room_id,
            database_path=database_path,
            progress=progress,
        )
        if arrival:
            return complete(arrival, continues=bool(arrival_context))
        ground_text = question
        if (
            dialogue
            and dialogue.get("clarification") == "请确认所需饲养间。"
            and question.strip("。！？，?! ") in {"生物岛", "生物岛设施", "珠江新城", "珠江新城设施"}
        ):
            ground_text = dialogue["question"] + "，设施选" + question
        grounding = ground_question(actor, ground_text, today, room_id=page_room_id, database_path=database_path)
        if grounding.clarification:
            reply = clarify(grounding.clarification, continues=ground_text != question)
            reply["dialogue"]["clarification"] = "请确认所需饲养间。"
            if grounding.follow_ups:
                reply["followUps"] = grounding.follow_ups
            return reply
        room_id = grounding.room_id
    if pinned and focus["resultPage"].get("ledgerBalances") and (metric := selected_count_metric(question)):
        if progress:
            progress("read_record", "核对所选数量统计表的登记结余")
        return complete(record_answer(actor, record, {"countMetric": metric}, room_id, database_path), continues=True)
    try:
        scope = (
            follow_up(context, body["action"])
            if "action" in body
            else (None if pinned else text_follow_up(context, question, today=today))
        )
    except Clarification as exc:
        return clarify(str(exc), exc.scope or context, continues=True)
    if scope is not None:
        return answer_scope(scope, continues=True)
    standalone = not (context or dialogue or history or focus)

    def local_answer():
        if headcount := recognize_headcount(question):
            person, species, source = headcount
            if ASSISTANT_SMART_QUERY and mentions_business_topic(person) and not explicit_person_role(question, person):
                # A business phrase can fit the same Chinese grammar as a short personal name.
                return None
            metric = explicit_count_metric(question)
            scope = Scope(
                "current_animals",
                person,
                source=source,
                species=species,
                count_metric="cages" if metric == "cages" else None,
            )
            if len(explicit_person_roles(question)) > 1:
                return clarify(
                    "请确认按项目负责人还是实验负责人查询。",
                    scope,
                )
            role = explicit_person_role(question, person)
            if context and context.kind == "current_animals" and context.person == person:
                # A standalone local parse cannot safely choose between a previous ledger date and today.
                if context.ledger_period:
                    return None
                return answer_scope(
                    replace(
                        context,
                        species=species or context.species,
                        source=source or context.source,
                        person_role=role or context.person_role,
                        count_metric=(metric or context.count_metric) if context.count_metric else scope.count_metric,
                    ),
                    continues=True,
                )
            return answer_scope(replace(scope, person_role=role))
        if room_id and question.rstrip("？?。") == "这里还有几个空笼位":
            counts = run_queries(
                actor,
                [
                    {
                        "dataset": "slots",
                        "filters": [{"field": "available", "op": "eq", "value": True}],
                        "metrics": [{"op": "count", "as": "slots"}],
                    }
                ],
                room_id=room_id,
                database_path=database_path,
                progress=progress,
            )
            free = counts[0]["rows"][0]["slots"]
            return complete({"answer": f"所选饲养间有 **{free} 个空笼位**。", "textFormat": "markdown", "results": []})
        operational = operational_answer(
            actor,
            question,
            today,
            database_path=database_path,
            progress=progress,
            clarify_fee=context is None,
            room_id=room_id,
        )
        return complete(operational) if operational else None

    if standalone and (reply := local_answer()):
        return reply
    catalog = describe_catalog(actor, database_path=database_path)
    if progress is not None:
        progress("plan_query", "使用 DeepSeek 理解提问并规划查询")
    previous = planner_dialogue(dialogue)
    previous_datasets = (previous or {}).get("datasets", [])
    if record is not None:
        previous_datasets = [*previous_datasets, focus["resultPage"]["dataset"]]
    kind = context.kind if context else None
    selected = (
        planner_catalog(catalog, question, previous_datasets=previous_datasets, context_kind=kind)
        if ASSISTANT_SMART_QUERY
        else catalog
    )
    selected = {**selected, "businessDate": today.isoformat()}
    planner_args = (selected, question, history, kind, previous)
    hint = {**(scope_hint(context) or {}), **focus, **(grounding.hints if grounding else {})}
    repaired = False

    def refresh_session():
        nonlocal actor
        if refresh_actor is not None:
            current = refresh_actor()
            require_account(current)
            if current["id"] != actor["id"]:
                raise PermissionError("会话已变更，请重新发起查询")
            actor = current

    try:
        plan = _plan(*planner_args, hint or None)
        if _loses_fee_species(plan, context, question):
            repaired = True
            if progress:
                progress("plan_query", "按物种重新规划饲养费明细查询")
            refresh_session()
            authorize_use(actor, database_path=database_path)
            emit_event("assistant_query_repair", stage="fee_species", component="assistant")
            retry = _plan(*planner_args, {**hint, "requireSpeciesFeeIntent": True})
            intent = retry.get("intent") if isinstance(retry, dict) else None
            update = retry.get("followUp") if isinstance(retry, dict) else None
            if (
                (isinstance(intent, dict) and intent.get("kind") == "feeding_fee" and "species" in intent)
                or (
                    isinstance(update, dict)
                    and context
                    and context.kind == "feeding_fee"
                    and ("species" in update or context.species)
                    and not _loses_fee_species(retry, context, question)
                )
                or (isinstance(retry, dict) and "clarification" in retry)
            ):
                plan = retry
            else:
                plan = {
                    "clarification": "请确认要单独核对哪个物种的饲养费。",
                    "continuesPrevious": bool(context and plan.get("continuesPrevious") is not False),
                }
    except AssistantUnavailable:
        if (
            not pinned
            and context
            and context.kind == "current_animals"
            and context.person
            and not context.ledger_period
        ):
            if changes := inherit_headcount_subject(question, context.person):
                species, source = changes
                return answer_scope(
                    replace(
                        context,
                        species=species or context.species,
                        source=source or context.source,
                        count_metric=explicit_count_metric(question) or context.count_metric,
                    ),
                    continues=True,
                )
        if not standalone and not pinned and (reply := local_answer()):
            return reply
        raise

    def dispatch(plan):
        if not isinstance(plan, dict):
            if ASSISTANT_SMART_QUERY:
                raise _Repair("query_shape")
            raise AssistantModelError("模型返回的查询格式无效")
        explicit_continuation = plan.get("continuesPrevious")
        continues = plan.get(
            "continuesPrevious",
            bool(dialogue and dialogue.get("clarification")) or bool(context and "clarification" in plan),
        )
        if not isinstance(continues, bool):
            raise AssistantModelError("模型返回的对话范围无效")
        plan = {key: value for key, value in plan.items() if key != "continuesPrevious"}
        requests = plan.get("queries")
        if len(plan) != 1:
            if ASSISTANT_SMART_QUERY:
                raise _Repair("query_shape")
            raise AssistantModelError("模型返回多个查询方案，请重新提问")
        if "record" in plan:
            if progress:
                progress("read_record", "核对所选记录的最新信息")
            return complete(record_answer(actor, record, plan["record"], room_id, database_path), continues=True)
        if pinned and plan.keys() != {"clarification"}:
            return clarify("请说明要查看所选记录的哪个字段，或移除记录引用以查询其他内容。", continues=True)
        if "followUp" in plan:
            if explicit_continuation is False:
                raise AssistantModelError("模型返回多个查询方案，请重新提问")
            try:
                scope = planned_follow_up(context, plan["followUp"], question, today)
            except Clarification as exc:
                return clarify(str(exc), exc.scope or context, continues=True)
            except QueryError as exc:
                raise AssistantModelError("模型未识别出有效的追问范围，请补充要更改的条件") from exc
            return answer_scope(scope, continues=True)
        if "intent" in plan:
            try:
                intent = plan["intent"]
                if ASSISTANT_SMART_QUERY and isinstance(intent, dict) and intent.get("kind") == "room_arrivals":
                    reply = room_arrival_answer(
                        actor,
                        question,
                        today,
                        intent=intent,
                        arrival_context=arrival_context if continues else None,
                        room_id=page_room_id,
                        database_path=database_path,
                        progress=progress,
                    )
                    if reply:
                        return complete(reply, continues=continues)
                    raise _Repair("source")
                if (
                    explicit_continuation is None
                    and context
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
                ):
                    continues = True
                if continues and context and isinstance(intent, dict) and intent.get("kind") == context.kind:
                    scope = resume_intent(context, intent, question, today)
                else:
                    scope = planned_scope(
                        intent,
                        question,
                        history if continues or not dialogue else [],
                        today,
                        previous_question=dialogue["question"] if continues and dialogue else None,
                    )
            except Clarification as exc:
                return clarify(str(exc), exc.scope or (context if continues else None), continues=continues)
            except QueryError as exc:
                raise AssistantModelError("模型未识别出有效的查询范围，请补充负责人或 IACUC 编号") from exc
            return answer_scope(scope, continues=continues)
        if requests in (None, []):
            clarification = plan.get("clarification")
            if (
                not isinstance(clarification, str)
                or not clarification.strip()
                or len(clarification) > MAX_MESSAGE_LENGTH
            ):
                raise AssistantModelError("模型未返回可用查询，请试着说明范围和要查看的字段")
            if grounding and _asks_known_scope(clarification, grounding):
                raise _Repair("resolved_scope")
            return {
                **clarify(clarification.strip(), context if continues else None, continues=continues),
                "textFormat": "markdown",
            }
        role = explicit_person_role(question)
        owner_fee_context = (
            explicit_continuation is not False
            and context is not None
            and context.kind == "feeding_fee"
            and context.person_role == "owner"
        )
        if (
            (role == "owner" or (role is None and owner_fee_context))
            and isinstance(requests, list)
            and any(
                isinstance(request, dict) and request.get("dataset") == "feeding_fee_monthly" for request in requests
            )
        ):
            if owner_fee_context and context.person:
                return clarify("请确认这次要核对的月份和关联 IACUC。", context, continues=True)
            return clarify(
                "按实验负责人核对饲养费时，请提供姓名、月份和关联 IACUC。",
                context if owner_fee_context else None,
                continues=continues or owner_fee_context,
            )
        if not ASSISTANT_SMART_QUERY:
            results = run_queries(actor, requests, database_path=database_path, progress=progress, room_id=room_id)
            if progress:
                progress("summarize", "整理查询结果")
            return complete({"answer": _answer(results), "results": results}, continues=continues)
        return generic(requests, continues=explicit_continuation is True, topic_continues=continues)

    executed = []

    def generic(requests, *, continues, topic_continues):
        if (
            not isinstance(requests, list)
            or not 1 <= len(requests) <= 4
            or not all(isinstance(q, dict) for q in requests)
        ):
            raise _Repair("query_shape")
        if continues and dialogue and dialogue.get("queryToken"):
            try:
                requests = continue_queries(
                    actor,
                    dialogue,
                    requests,
                    question,
                    room_id=page_room_id,
                    database_path=database_path,
                    replacement_room_id=room_id if grounding and grounding.room.mentioned else None,
                    periods=grounding.periods if grounding else (),
                )
            except (PageExpired, PermissionError):
                raise
            except QueryError as exc:
                return clarify(str(exc), continues=True)
        if grounding:
            try:
                requests = grounding.apply(requests)
            except QueryError as exc:
                raise _Repair("scope") from exc
        # The page lock is reapplied for every turn; only implicit room predicates belong in saved dialogue scope.
        saved_scope = [in_room(q, room_id) for q in requests] if room_id and not page_room_id else requests
        scoped = [in_room(q, page_room_id) for q in saved_scope] if page_room_id else saved_scope
        try:
            prepared = prepare_queries(question, scoped)
        except PlanMismatch:
            raise
        except QueryError as exc:
            raise _Repair("query_shape") from exc
        if prepared in executed:
            raise _Repair("repeated_plan")
        executed.append(prepared)
        with authorized_snapshot(actor, database_path=database_path) as (_, _, access):
            execution_access = access
        try:
            results = run_queries(
                actor,
                prepared,
                database_path=database_path,
                progress=progress,
                expected_access=execution_access,
                page_requests=scoped,
            )
        except (PermissionError, QueryLimitError, PageExpired):
            raise
        except QueryError as exc:
            raise _Repair("query_shape") from exc
        answer, evidence, metadata = query_outcome(prepared, results)
        results = public_results(scoped, results)
        if _needs_review(scoped, selected):
            if progress:
                progress("review_query", "核对统计口径和查询范围")
            try:
                verdict = _review(selected, question, history, previous, hint, metadata)
            except AssistantModelError:
                verdict = None
            refresh_session()
            with authorized_snapshot(actor, database_path=database_path) as (_, _, current_access):
                if execution_access != current_access:
                    raise PermissionError("查询数据范围已变化，请重新提问。")
            if isinstance(verdict, dict) and verdict.get("status") == "revise":
                reason = verdict.get("reason")
                correction = verdict.get("plan")
                if not isinstance(reason, str) or reason not in _REVIEW_REASONS or not isinstance(correction, dict):
                    return incomplete()
                raise _Repair(reason, correction)
            if not isinstance(verdict, dict) or verdict.get("status") != "ok":
                evidence = {
                    **evidence,
                    "completeness": "partial",
                    "missing": [*evidence.get("missing", []), "模型口径复核未完成，以下为站内查询结果。"],
                }
        if progress:
            progress("summarize", "整理查询结果")
        result = complete({"answer": answer, "evidence": evidence, "results": results}, continues=topic_continues)
        token = remember_scope(
            actor, saved_scope, room_id=page_room_id, database_path=database_path, expected_access=execution_access
        )
        if token:
            result["dialogue"]["queryToken"] = token
        return result

    def incomplete():
        authorize_use(actor, database_path=database_path)
        return complete(
            {
                "answer": "现有查询还无法核实这个问题的统计口径。",
                "evidence": {"basis": "查询范围或统计指标未通过核对。", "completeness": "unknown"},
                "results": [],
            },
            continues=bool(context or arrival_context or dialogue),
        )

    while True:
        refresh_session()
        try:
            return dispatch(plan)
        except (PlanMismatch, _Repair) as exc:
            if repaired:
                return incomplete()
            repaired = True
            emit_event("assistant_query_repair", stage=exc.code, component="assistant")
            if progress:
                progress("repair_query", "重新核对查询条件")
            correction = getattr(exc, "plan", None)
            if correction is None:
                # Retrieve fresh authorized definitions; model feedback contains no stored values.
                latest_catalog = describe_catalog(actor, database_path=database_path)
                full = {**planner_catalog(latest_catalog, ""), "businessDate": today.isoformat()}
                try:
                    correction = _plan(full, question, history, kind, previous, {**hint, "repairReason": exc.code})
                except AssistantModelError:
                    refresh_session()
                    return incomplete()
            # A repair belongs to the same turn. An omitted continuation flag must
            # not detach a corrected query from its authorized server-side predicates.
            if isinstance(plan, dict) and isinstance(correction, dict) and "continuesPrevious" in plan:
                correction = {**correction, "continuesPrevious": plan["continuesPrevious"]}
                if (
                    plan["continuesPrevious"]
                    and dialogue
                    and dialogue.get("queryToken")
                    and "queries" in plan
                    and not correction.keys() & {"queries", "clarification"}
                ):
                    return incomplete()
            if correction == plan:
                return incomplete()
            plan = correction
