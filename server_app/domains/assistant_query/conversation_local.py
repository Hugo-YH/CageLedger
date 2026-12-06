"""Answer locally recognizable questions before sending a request to the planner."""

from dataclasses import replace

from .animal_question import explicit_count_metric, explicit_person_role, explicit_person_roles, recognize_headcount
from .capabilities import mentions_business_topic
from .grounding import ground_question
from .intent import Scope
from .model import QueryError
from .operational_questions import operational_answer


def local_answer(
    actor,
    question,
    today,
    *,
    context,
    room_id,
    database_path,
    progress,
    smart,
    clarify,
    answer_scope,
    complete,
    execute_queries,
):
    if headcount := recognize_headcount(question):
        person, species, source = headcount
        if smart and mentions_business_topic(person) and not explicit_person_role(question, person):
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
        counts = execute_queries(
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


def chosen_room_from_dialogue(actor, dialogue, question, choice_id, today, page_room_id, database_path):
    pending = (dialogue or {}).get("pending", {})
    if pending.get("field") == "room" and pending.get("options"):
        original = dialogue["question"]
        available = ground_question(actor, original, today, room_id=page_room_id, database_path=database_path)
        if selected := available.select_room(question, choice_id):
            return selected
    if choice_id:
        raise QueryError("这个澄清选项已不可用，请重新查询。")
    return None
