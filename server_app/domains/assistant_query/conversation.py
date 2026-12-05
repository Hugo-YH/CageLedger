"""Translate natural-language questions into bounded business queries."""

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
    recognize_headcount,
    selected_count_metric,
)
from .animal_sources import room_headcount_scope
from .answer_shape import review_only_inverts_verified_rank, unpack_answer_shape
from .answers import business_answer, clarify_scope, legacy_answer
from .business_routes import asks_saved_sheet_metadata
from .business_workflows import WORKFLOW_GUIDE, local_query_plan, workflow_answer
from .capabilities import mentions_business_topic, planner_catalog
from .comparison_calendar import ground_month_comparison
from .dialogue import (
    CLARIFICATION_FIELDS,
    MAX_MESSAGE_LENGTH,
    new_topic_question,
    planner_dialogue,
    read_choice_id,
    read_question,
    review_payload,
    room_choice_question,
    scope_hint,
    with_dialogue,
)
from .feedback_modules import FeedbackModuleChoice, feedback_module_guard
from .grounding import ground_question, query_room_labels
from .intent import (
    Clarification,
    Scope,
    business_today,
    explicit_fee_metric_scope,
    follow_up,
    planned_follow_up,
    planned_scope,
    read_context,
    resume_intent,
    text_follow_up,
)
from .model import QueryError, QueryLimitError
from .model_routing import note_model_repair, raise_if_model_turn_cancelled, request_model_json, track_model_turn
from .operational_questions import operational_answer
from .paging import PageExpired
from .planner_prompts import PLANNER, REVIEWER, SMART_PLANNER
from .planner_repair import QueryRepair, repair_context
from .provenance import with_business_evidence
from .query import authorize_use, authorized_snapshot, describe_catalog, in_room, run_queries
from .query_continuity import bind_implicit_refinement, continue_queries, remember_scope
from .query_evidence import (
    PlanMismatch,
    normalize_answer_queries,
    prepare_queries,
    public_results,
    query_outcome,
    selected_record_answer,
)
from .query_refinement import (
    FollowUpClarification,
    corrected_calendar_question,
    generic_follow_up_queries,
)
from .references import read_focus, record_answer
from .review_policy import (
    asks_known_scope,
    bind_correction,
    incomplete_message,
    intent_continues,
    loses_fee_species,
    needs_review,
    repaired_fee_plan,
    review_confirms_scope,
)
from .room_arrivals import room_arrival_answer
from .settings import require_account
from .verified_readouts import plan_readout, render_readout, spoken_question

PLANNING_SLOTS = BoundedSemaphore(2)
_REVIEW_REASONS = {"source", "unit", "period", "scope", "grain"}
_MODEL_ERRORS = {
    "model_call_budget": "本轮已用完模型调用次数，可以缩小查询范围后重试。",
    "model_deadline": "本轮模型查询已超时，请重试。",
    "model_timeout": "模型响应超时，请重试。",
    "model_rate_limited": "模型当前请求较多，请稍后重试。",
    "model_configuration": "模型连接配置不可用，请联系管理员。",
    "model_truncated_response": "模型未能完整返回查询方案，可以先查询一个指标。",
}


class AssistantModelError(RuntimeError):
    """The configured model could not produce a readable query plan."""

    def __init__(self, message="", *, code="assistant_model_error"):
        super().__init__(message)
        self.code = code


class AssistantUnavailable(AssistantModelError):
    """Natural-language planning is unavailable or busy."""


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
    return _call_model(PLANNER + (SMART_PLANNER + WORKFLOW_GUIDE if ASSISTANT_SMART_QUERY else ""), prompt)


def _call_model(system, prompt):
    if not DEEPSEEK_API_KEY:
        raise AssistantUnavailable("尚未配置 DeepSeek，暂时无法解析自然语言问题", code="model_configuration")
    if not PLANNING_SLOTS.acquire(blocking=False):
        raise AssistantUnavailable("助手当前繁忙，请稍后重试", code="model_busy")
    try:
        return request_model_json(deepseek_chat_json, system, prompt, smart=ASSISTANT_SMART_QUERY)
    except (ValueError, OSError) as exc:
        code = getattr(exc, "code", "assistant_model_error")
        error = AssistantUnavailable if code in {"model_configuration", "model_rate_limited"} else AssistantModelError
        raise error(_MODEL_ERRORS.get(code, "暂时无法从模型取得查询，请稍后重试"), code=code) from exc
    finally:
        PLANNING_SLOTS.release()


def _review(catalog, question, history, dialogue, hint, metadata):
    return _call_model(SMART_PLANNER + REVIEWER, review_payload(catalog, question, history, dialogue, hint, metadata))


def _chosen_room(actor, dialogue, question, choice_id, today, page_room_id, database_path):
    pending = (dialogue or {}).get("pending", {})
    if pending.get("field") == "room" and pending.get("options"):
        original = dialogue["question"]
        available = ground_question(actor, original, today, room_id=page_room_id, database_path=database_path)
        if selected := available.select_room(question, choice_id):
            return selected
    if choice_id:
        raise QueryError("这个澄清选项已不可用，请重新查询。")
    return None


@track_model_turn
def ask(actor, body, *, refresh_actor=None, database_path=None, progress=None, cancelled=None):
    require_account(actor)
    question, history, dialogue = read_question(body)
    today = business_today()
    if ASSISTANT_SMART_QUERY:
        question = corrected_calendar_question(spoken_question(question), today)
    page_room_id, record = body.get("roomId"), body.get("record")
    room_id = page_room_id
    arrival_context = body.get("arrivalContext")
    choice_id = read_choice_id(body["clarificationChoice"]) if "clarificationChoice" in body else None
    if ASSISTANT_SMART_QUERY and "action" not in body and (fresh_question := new_topic_question(question)):
        question, history, dialogue = fresh_question, [], None
        context, record, arrival_context, choice_id = None, None, None, None
    else:
        context = read_context(body.get("context"), today)
    pinned = isinstance(record, dict) and "row" in record
    if choice_id and (not ASSISTANT_SMART_QUERY or pinned or "action" in body):
        raise QueryError("请单独提交本轮需要确认的选项。")
    focus = read_focus(actor, room_id, record, database_path) if room_id is not None or record is not None else {}
    chosen_room = None

    def complete(reply, *, continues=False):
        raise_if_model_turn_cancelled()
        return with_dialogue(
            with_business_evidence(reply) if ASSISTANT_SMART_QUERY else reply,
            question,
            dialogue,
            continues=continues or chosen_room is not None,
        )

    def clarify(message, scope=None, *, continues=False, field=None, options=()):
        authorize_use(actor, database_path=database_path)
        return complete(clarify_scope(scope, message, field=field, options=options), continues=continues)

    def answer_scope(scope, *, continues=False):
        try:
            scope = explicit_fee_metric_scope(scope, question)
        except Clarification as exc:
            return clarify(str(exc), scope, continues=continues)
        reply = business_answer(
            actor,
            scope,
            today,
            database_path=database_path,
            progress=progress,
            room_id=room_id,
            spoken_room_id=grounding.room_id if grounding and grounding.room.mentioned else None,
            smart=ASSISTANT_SMART_QUERY,
        )
        return complete(reply, continues=continues)

    if progress is not None:
        authorize_use(actor, database_path=database_path)
        progress("resolve_question", "识别提问与查询范围")
    grounding = None
    if ASSISTANT_SMART_QUERY and not pinned and "action" not in body:
        chosen_room = _chosen_room(actor, dialogue, question, choice_id, today, page_room_id, database_path)
        if chosen_room:
            question = chosen_room.question
        ground_text = question if chosen_room else room_choice_question(dialogue, question)
        grounding = chosen_room or ground_question(
            actor, ground_text, today, room_id=page_room_id, database_path=database_path
        )
        if not grounding.clarification and record is None:
            grounding = ground_month_comparison(grounding, question, today)
            if grounding is None:
                return clarify("请确认要核对哪一天，或从期初累计到哪个截止日。", continues=bool(dialogue), field="date")
            if reply := workflow_answer(
                actor,
                question,
                today,
                dialogue=dialogue,
                context=context,
                room_id=grounding.room_id,
                page_room_id=page_room_id,
                database_path=database_path,
                progress=progress,
            ):
                return complete(reply, continues=bool(reply.pop("_continues", False)))
        arrival = room_arrival_answer(
            actor,
            question,
            today,
            arrival_context=arrival_context,
            room_id=chosen_room.room_id if chosen_room else page_room_id,
            database_path=database_path,
            progress=progress,
        )
        if arrival:
            return complete(arrival, continues=bool(arrival_context))
        if grounding.clarification:
            options = grounding.room_options
            reply = clarify(grounding.clarification, continues=ground_text != question, field="room", options=options)
            reply["dialogue"]["clarification"] = "请确认所需饲养间。"
            if grounding.follow_ups:
                reply["followUps"] = grounding.follow_ups
            return reply
        room_id = grounding.room_id
        if not context and record is None and (animal_scope := room_headcount_scope(question, grounding, today)):
            return answer_scope(animal_scope)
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
    repair_reason = None
    repair_continues = False
    local_plan = None
    local_scope_resolved = False
    if ASSISTANT_SMART_QUERY and not pinned:
        local_plan = local_query_plan(
            actor,
            question,
            today,
            catalog,
            grounding,
            standalone=standalone,
            dialogue=dialogue if not context else None,
            room_id=page_room_id,
            database_path=database_path,
        )
        if local_plan is not None:
            local_scope_resolved = local_plan.pop("_scopeResolved", None) is True
    if progress and local_plan is None:
        progress("plan_query", "理解提问并选择业务来源")

    def refresh_session():
        nonlocal actor
        raise_if_model_turn_cancelled()
        if refresh_actor is not None:
            current = refresh_actor()
            require_account(current)
            if current["id"] != actor["id"]:
                raise PermissionError("会话已变更，请重新发起查询")
            actor = current

    try:
        plan = local_plan or _plan(*planner_args, hint or None)
        if loses_fee_species(plan, context, question):
            repaired = True
            note_model_repair("fee_species")
            if progress:
                progress("plan_query", "按物种重新规划饲养费明细查询")
            refresh_session()
            authorize_use(actor, database_path=database_path)
            emit_event("assistant_query_repair", stage="fee_species", component="assistant")
            retry = _plan(*planner_args, {**hint, "requireSpeciesFeeIntent": True})
            plan = repaired_fee_plan(retry, plan, context, question)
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
        nonlocal repair_continues
        plan, expectation = unpack_answer_shape(plan) if ASSISTANT_SMART_QUERY else (plan, None)
        if not isinstance(plan, dict):
            if ASSISTANT_SMART_QUERY:
                raise QueryRepair("query_shape")
            raise AssistantModelError("模型返回的查询格式无效")
        explicit_continuation = plan.get("continuesPrevious")
        continues = plan.get(
            "continuesPrevious",
            bool(dialogue and dialogue.get("clarification")) or bool(context and "clarification" in plan),
        )
        if not isinstance(continues, bool):
            if ASSISTANT_SMART_QUERY:
                raise QueryRepair("query_shape")
            raise AssistantModelError("模型返回的对话范围无效")
        repair_continues = continues or ("followUp" in plan and explicit_continuation is not False)
        plan = {key: value for key, value in plan.items() if key != "continuesPrevious"}
        requests = plan.get("queries")
        if len(plan) != 1:
            if ASSISTANT_SMART_QUERY:
                raise QueryRepair("query_shape")
            raise AssistantModelError("模型返回多个查询方案，请重新提问")
        if "record" in plan:
            if progress:
                progress("read_record", "核对所选记录的最新信息")
            reply = record_answer(actor, record, plan["record"], room_id, database_path)
            return complete(selected_record_answer(question, reply) if ASSISTANT_SMART_QUERY else reply, continues=True)
        if pinned and plan.keys() != {"clarification"}:
            return clarify(
                "请说明要查看所选记录的哪个字段，或移除记录引用以查询其他内容。", continues=True, field="record"
            )
        if "followUp" in plan:
            if explicit_continuation is False:
                if ASSISTANT_SMART_QUERY:
                    raise QueryRepair("follow_up_shape")
                raise AssistantModelError("模型返回多个查询方案，请重新提问")
            if ASSISTANT_SMART_QUERY and context is None and dialogue and dialogue.get("queryToken"):
                try:
                    requests = generic_follow_up_queries(
                        actor,
                        dialogue,
                        plan["followUp"],
                        question,
                        today,
                        room_id=page_room_id,
                        database_path=database_path,
                        periods=grounding.periods if grounding else (),
                    )
                except (PageExpired, PermissionError):
                    raise
                except FollowUpClarification as exc:
                    return clarify(str(exc), continues=True, field="scope")
                except QueryError as exc:
                    raise QueryRepair("follow_up_shape") from exc
                return generic(requests, continues=True, topic_continues=True, expectation=expectation)
            try:
                scope = planned_follow_up(context, plan["followUp"], question, today)
            except Clarification as exc:
                return clarify(str(exc), exc.scope or context, continues=True)
            except QueryError as exc:
                if ASSISTANT_SMART_QUERY:
                    raise QueryRepair("follow_up_shape") from exc
                raise AssistantModelError("模型未识别出有效的追问范围，请补充要更改的条件") from exc
            return answer_scope(scope, continues=True)
        if (
            ASSISTANT_SMART_QUERY
            and asks_saved_sheet_metadata(question)
            and ("intent" in plan or "clarification" in plan and re.search("负责人|姓名", str(plan["clarification"])))
        ):
            raise PlanMismatch("source", "请从 quantity_sheets 查询所问的表头字段，在结算月份内保留用户给出的筛选。")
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
                    raise QueryRepair("source")
                if (
                    ASSISTANT_SMART_QUERY
                    and isinstance(intent, dict)
                    and intent.get("kind") in {"period_comparison", "record_chain"}
                ):
                    workflow = workflow_answer(
                        actor,
                        question,
                        today,
                        dialogue=dialogue if explicit_continuation is not False else None,
                        context=context if explicit_continuation is not False else None,
                        room_id=room_id,
                        page_room_id=page_room_id,
                        database_path=database_path,
                        progress=progress,
                        intent=intent,
                    )
                    if workflow is None:
                        raise QueryRepair("scope")
                    return complete(workflow, continues=workflow.pop("_continues", continues))
                if explicit_continuation is None and intent_continues(context, intent, question):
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
            except (PageExpired, QueryLimitError, PermissionError):
                raise
            except QueryError as exc:
                if ASSISTANT_SMART_QUERY:
                    raise QueryRepair("intent_scope") from exc
                raise AssistantModelError("模型未识别出有效的查询范围，请补充负责人或 IACUC 编号") from exc
            return answer_scope(scope, continues=continues)
        if requests in (None, []):
            clarification = plan.get("clarification")
            field = None
            follow_ups = []
            if ASSISTANT_SMART_QUERY and isinstance(clarification, dict):
                allowed = {"field", "title"}
                if local_plan is not None and not repaired:
                    allowed.add("options")
                if clarification.keys() - allowed or not {"field", "title"} <= clarification.keys():
                    raise QueryRepair("query_shape")
                field = clarification["field"]
                if not isinstance(field, str) or field not in CLARIFICATION_FIELDS:
                    raise QueryRepair("query_shape")
                follow_ups = [
                    {"label": option["label"], "question": option["label"], "continuesPrevious": True}
                    for option in clarification.get("options", ())
                ]
                clarification = clarification["title"]
            if (
                not isinstance(clarification, str)
                or not clarification.strip()
                or len(clarification) > MAX_MESSAGE_LENGTH
            ):
                if ASSISTANT_SMART_QUERY:
                    raise QueryRepair("query_shape")
                raise AssistantModelError("模型未返回可用查询，请试着说明范围和要查看的字段")
            if (grounding and asks_known_scope(clarification, grounding, field=field)) or (
                field == "period" and continues and context and context.months
            ):
                raise QueryRepair("resolved_scope")
            return {
                **clarify(clarification.strip(), context if continues else None, continues=continues, field=field),
                "textFormat": "markdown",
                **({"followUps": follow_ups} if follow_ups else {}),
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
            return complete({"answer": legacy_answer(results), "results": results}, continues=continues)
        return generic(
            requests,
            continues=explicit_continuation is True,
            topic_continues=continues,
            expectation=expectation,
            scope_resolved=local_scope_resolved and not repaired,
        )

    executed = []

    def generic(requests, *, continues, topic_continues, expectation, scope_resolved=False):
        if (
            not isinstance(requests, list)
            or not 1 <= len(requests) <= 4
            or not all(isinstance(q, dict) for q in requests)
        ):
            raise QueryRepair("query_shape")
        if continues and dialogue and dialogue.get("queryToken") and not scope_resolved:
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
                raise QueryRepair("scope") from exc
        try:
            requests, expectation, readout = plan_readout(question, requests, expectation, today, inherited=continues)
            requests = normalize_answer_queries(
                question, requests, expectation=expectation, today=today, inherited=continues
            )
        except PlanMismatch:
            raise
        except QueryError as exc:
            raise QueryRepair("query_shape") from exc
        # The page lock is reapplied for every turn; only implicit room predicates belong in saved dialogue scope.
        saved_scope = [in_room(q, room_id) for q in requests] if room_id and not page_room_id else requests
        scoped = [in_room(q, page_room_id) for q in saved_scope] if page_room_id else saved_scope
        try:
            prepared = prepare_queries(question, scoped)
        except PlanMismatch:
            raise
        except QueryError as exc:
            raise QueryRepair("query_shape") from exc
        if prepared in executed:
            raise QueryRepair("repeated_plan")
        executed.append(prepared)
        with authorized_snapshot(actor, database_path=database_path) as (conn, _, access):
            execution_access = access
            room_labels = query_room_labels(conn, access, scoped)
        try:
            results = run_queries(
                actor,
                prepared,
                database_path=database_path,
                progress=progress,
                expected_access=execution_access,
                page_requests=scoped,
                before_read=feedback_module_guard(question, dialogue if continues else None, page_room_id, today),
            )
        except FeedbackModuleChoice as exc:
            return complete(exc.reply, continues=topic_continues)
        except (PermissionError, QueryLimitError, PageExpired):
            raise
        except QueryError as exc:
            raise QueryRepair("query_shape") from exc
        answer, evidence, metadata = query_outcome(
            prepared,
            results,
            output_requests=scoped,
            question=question,
            periods=grounding.periods if grounding else (),
            expectation=expectation,
            today=today,
        )
        answer, evidence = render_readout(readout, results, answer, evidence)
        if room_labels:
            other_labels = [label for label in evidence.get("scopeLabels", ()) if label != "已选饲养间"]
            evidence["scopeLabels"] = list(dict.fromkeys([*room_labels, *other_labels]))
        results = public_results(scoped, results)
        evidence["reviewStatus"] = "not_required"
        if (local_plan is None or repaired) and needs_review(scoped, selected):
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
                if not isinstance(reason, str) or reason not in _REVIEW_REASONS:
                    return incomplete()
                if not review_confirms_scope(reason, metadata) and not (
                    reason in {"grain", "period", "unit"}
                    and review_only_inverts_verified_rank(question, scoped, correction, today=today)
                ):
                    raise QueryRepair(reason, correction if isinstance(correction, dict) else None)
                verdict = {"status": "ok"}
            if not isinstance(verdict, dict) or verdict.get("status") != "ok":
                evidence = {
                    **evidence,
                    "completeness": "partial",
                    "missing": [*evidence.get("missing", []), "模型口径复核未完成，以下为站内查询结果。"],
                    "reviewStatus": "unavailable",
                }
            else:
                evidence["reviewStatus"] = "verified"
        if progress:
            progress("summarize", "整理查询结果")
        result = complete({"answer": answer, "evidence": evidence, "results": results}, continues=topic_continues)
        token = remember_scope(
            actor,
            (
                [in_room(readout.scope, room_id) if room_id and not page_room_id else readout.scope]
                if readout
                else saved_scope
            ),
            question=question,
            deadline_readout=readout.window if readout else (),
            room_id=page_room_id,
            database_path=database_path,
            expected_access=execution_access,
        )
        if token:
            result["dialogue"]["queryToken"] = token
        return result

    def incomplete():
        authorize_use(actor, database_path=database_path)
        message, basis, next_step = incomplete_message(repair_reason)
        return complete(
            {
                **clarify_scope(context if repair_continues else None, message, next_step),
                "evidence": {"basis": basis, "completeness": "unknown", "dataCompleteness": "unknown"},
            },
            continues=repair_continues,
        )

    while True:
        refresh_session()
        if ASSISTANT_SMART_QUERY and not repaired:
            plan = bind_implicit_refinement(plan, dialogue, question)
        try:
            return dispatch(plan)
        except (PlanMismatch, QueryRepair) as exc:
            if isinstance(exc, PlanMismatch) and exc.code == "date_direction":
                return clarify(str(exc), continues=bool(dialogue and plan.get("continuesPrevious")), field="period")
            if exc.code != "repeated_plan":
                repair_reason = exc.code
            if repaired:
                return incomplete()
            repaired = True
            note_model_repair(exc.code)
            emit_event("assistant_query_repair", stage=exc.code, component="assistant")
            if progress:
                progress("repair_query", "重新核对查询条件")
            correction = getattr(exc, "plan", None)
            if correction is None:
                latest_catalog = describe_catalog(actor, database_path=database_path)
                full = {**planner_catalog(latest_catalog, ""), "businessDate": today.isoformat()}
                try:
                    repair_hint = repair_context(hint, exc, plan, full)
                    correction = _plan(full, question, history, kind, previous, repair_hint)
                except AssistantModelError:
                    refresh_session()
                    return incomplete()
            correction = bind_correction(plan, correction, dialogue)
            if correction is None or correction == plan:
                return incomplete()
            plan = correction
