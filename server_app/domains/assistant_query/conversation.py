"""Translate natural-language questions into bounded business queries."""

import json
from dataclasses import replace
from threading import BoundedSemaphore

from server_app.config import DEEPSEEK_API_KEY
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
from .dialogue import MAX_MESSAGE_LENGTH, read_dialogue, read_message, scope_hint, with_dialogue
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
from .model import QueryError
from .operational_questions import operational_answer
from .query import authorize_use, describe_catalog, run_queries
from .references import read_focus, record_answer
from .settings import require_account

MAX_HISTORY = 8
PLANNING_SLOTS = BoundedSemaphore(2)
PLANNER = """
你是 CageLedger 的只读查询规划器。根据提供的数据目录和提问生成 JSON 对象。
按项目负责人或实验负责人查在养只数、占用笼数或月度饲养费时，优先生成一个标准意图：
{"intent":{"kind":"current_animals","person":"张三"}} 或 {"intent":{"kind":"feeding_fee","person":"张三"}}。
「张三组」的项目负责人为「张三」，「张三教授」只表示姓名为「张三」。后端按提问识别角色并核对人员匹配。
在养和饲养费查询都可传 species，例如「兔子」对应 rabbit、「猴子」「猕猴」对应 monkey。若用户问具体品系或多个物种，使用能区分该口径的资料查询或澄清。
问用了几笼、笼位个数时传 countMetric:"cages"，问几只可传 "animals"。同一来源同时展示笼数和只数。
空笼位、笼架数和笼日有各自口径，请按对应目录查询。不要用表张数、明细行数或累计每日结余回答在养笼数。
提问明确提供伦理编号或原始负责人组合时，可分别传 iacuc 或 group。不要猜姓名、编号或金额。后端执行实际查询和计算。
饲养费标准意图适用于完整月份或本月至今。遇到「上个季度」「去年上半年」等说法，可在 intent 内传 period：
{"text":"上个季度","startMonth":"2026-07","endMonth":"2026-09"}。text 必须逐字引用本轮的时间说法。
按提供的上海日期换算起止月份，均包含在范围内，最多 24 个月。仅明确问本月至今时加 throughToday: true。
如果时间不明确、涉及历史具体日或无法确定完整月份，提出澄清，不猜测日期。
历史在养只数和笼数同样用 current_animals，历史数据来自已保存数量统计表。传 ledgerPeriod，例如
{"text":"10月","date":"2026-10"} 或 {"text":"10月30日","date":"2026-10-30"}，text 逐字引用用户的时间说法。
只指定月份时保留月份，由系统询问具体日。缺负责人或饲养费月份时也先输出已识别的标准意图，省略缺少的字段。
查实缴、比较多个负责人、具体品系或跨模块复合问题可用通用查询。
处理本轮前，先判断是回答上轮澄清、修改既有查询，还是新提问。dialogue.question 是当前话题的原问题，
dialogue.clarification 是待回答的澄清，dialogue.datasets 是上一答复的数据集，contextScope 说明已确认的条件类型。
已确认的姓名和项目保留在站内。承接标准范围且 contextKind 存在时，输出 {"followUp":{需要更新的条件}}。
可更新 person、personRole（pi 或 owner）、iacuc、group、species。feeding_fee 可更新 period 和 feeMetric。
contextScope.requireSpeciesFeeIntent 表示全物种汇总无法回答本轮问题，请使用含物种的标准意图、修改已有费用条件的 followUp 或提出澄清。
上一轮查了饲养费，接着只问某种动物，是在原负责人和月份内筛选该物种的费用。保留费用主题。
例如「如果只算他们组养猕猴那部分呢」返回 {"followUp":{"species":"monkey"}}。若同时改月份或金额口径，在同一 followUp 中提交。
由后端核对实际账单是否有物种明细。不要自行断言数据缺失、要求重报已确认的条件或改查在养只数。
current_animals 可更新 countMetric、ledgerPeriod、source（cage_map 或 quantity_sheets）、species、detail（room 或 missing）。
例如上一轮问某组的小鼠，只追问「那用掉多少个笼子」，返回 {"followUp":{"countMetric":"cages"}}。
可以修改同一问法明确提出的多个条件，省略要沿用的字段。用户只补日期时不要要求重报负责人或物种。
“他们组”“她那边”“同一个项目”等指代沿用已确认的对象。不要把代词作为 person。完全沿用时可返回 {"followUp":{}}。
换物种只提交 species，明确改查全部动物时可提交 species:null。从历史日期改查当前时提交 ledgerPeriod:null。
用户未指定数量来源时省略 source，系统会核对可用来源。指定来源时可用 sourceText 逐字引用本轮的来源说法。
饲养费可用 feeMetric 指出本轮最关心的金额：产生额 grossAmount、应缴额 payableAmount、单位支持 supportAmount。
contextScope.currentRoom 表示用户选中了当前饲养间，“这里”即该房间。服务端会加房间条件，勿猜房间名或标识。
contextScope.resultPage 给出当前明细数据集、该页行数和可选的 selectedRow（从 1 开始）。
用户引用已选记录或“本页第一条”等明确指代时，输出 {"record":{"row":1,"select":["room.name","rack.name"]}}。
resultPage.ledgerBalances 表示数量统计表结余明细。追问某张表的笼数或只数时用 {"record":{"row":1,"countMetric":"cages"}} 或 "animals"。
从该数据集的目录选择能回答问题的字段，可用单值关联。selectedRow 已存在时沿用它，多种指代可能时请澄清。
仅有 resultPage 且问题没有引用页面或记录时照常处理其他话题。
承接没有结构化范围的对话时，用原问题和澄清补全 intent 或 queries，并在顶层加 "continuesPrevious":true。
新主题在顶层加 "continuesPrevious":false，并依据本轮内容重新规划。无法确定指代时，提出一个针对性澄清。
其余可查询问题输出 {"queries":[查询, ...]}，最多四个查询。intent、followUp、queries、clarification 只选一种。
仍需澄清、涉及目录没有的数据或要求执行操作时，输出 {"clarification":"简短中文问题或说明","continuesPrevious":true或false}。
clarification 可用 Markdown 加粗需要用户补充的条件，多种口径可分行列出。只标注关键词。
无需写 SQL、回答具体数字、修改记录或猜测数据。历史仅为对话。目录是唯一可用的数据集与字段。
查询格式：
{"dataset":"数据集 ID","select":["字段","关联.字段"],"filters":[{"field":"字段","op":"eq","value":"值"}],
 "whereRelated":[{"relation":"关联名","filters":[{"field":"字段","op":"eq","value":"值"}]}],
 "groupBy":["字段"],"metrics":[{"op":"sum","field":"字段","as":"英文字母开头的别名"}],
 "orderBy":[{"field":"字段或指标别名","direction":"asc"}],"limit":20,"offset":0}
仅填写需要的属性。详情用 select，分组或汇总用 groupBy/metrics；两类不要混用。
筛选支持 eq、ne、in、lt、lte、gt、gte、contains、isNull、notNull、person。in 的值是数组。
isNull、notNull 不传 value。person 仅用于 people 字段，精确匹配原始组合内的个人。
统计支持 count、countDistinct、countMissing、sum、min、max。整行计数 count 不带 field。
一对多关联只用 whereRelated 筛选存在性，取明细时改从关联的数据集查。
业务口径：
- 当前在养的笼位图来源从 occupancies 的 active 状态查。项目负责人匹配 pi，实验负责人匹配 owner。
  按完整 pi 分组以保留共同负责人范围。动物只数取 animalCount，笼数按 slotId 去重，查询可以同时返回三个指标：
  {"op":"sum","field":"animalCount","as":"recordedAnimals"}、
  {"op":"countDistinct","field":"slotId","as":"activeCages"}、
  {"op":"countMissing","field":"animalCount","as":"missingCages"}。
  如有缺项可另查询 isNull 的笼位。预留和历史占用不计入。数量统计表用于最近已保存的台账结余。
- 找空笼位用 slots 的 available 等于 true。待进驻用 placement_tasks，筛 pending 或 reserved。
- 按物种筛选饲养费必须用 feeding_fee 标准意图。通用 feeding_fee_monthly 是全物种金额。
  饲养费必须明确月份，过去 N 个月默认最近 N 个完整自然月。
  实验负责人查饲养费须用标准意图或提出澄清。按项目负责人和 IACUC 核对金额，避免把项目金额归给实验负责人个人。
  按 pi 筛选后逐月返回月份、完整 pi、产生饲养费、单位支持、应缴金额、状态与来源。
  需要合计时增加独立查询，按完整 pi 分组，并分别用 grossTotal、supportTotal、payableTotal
  对三个金额求和。共同负责人金额按组合单列。单据跟踪的报销单登记金额不能证明实际到账。
- 人名敬称可剥离，姓名精确匹配，遇到已知同名或只查个人的共同负责人组合时用 IACUC
  或完整负责人组合澄清。不要用名单索引推测历史财务归属。
"""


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
    if not DEEPSEEK_API_KEY:
        raise AssistantUnavailable("尚未配置 DeepSeek，暂时无法解析自然语言问题")
    if not PLANNING_SLOTS.acquire(blocking=False):
        raise AssistantUnavailable("助手当前繁忙，请稍后重试")
    try:
        prompt = {
            "date": business_today().isoformat(),
            "catalog": catalog,
            "previousQuestions": history,
            "question": question,
            **({"contextKind": context_kind} if context_kind else {}),
            **({"contextScope": context_scope} if context_scope else {}),
            **({"dialogue": dialogue} if dialogue else {}),
        }
        plan, _usage = deepseek_chat_json(
            PLANNER,
            json.dumps(prompt, ensure_ascii=False, separators=(",", ":")),
            sensitive_input=True,
            max_tokens=4096,
        )
        return plan
    except (ValueError, OSError) as exc:
        raise AssistantModelError("暂时无法从模型取得查询，请稍后重试") from exc
    finally:
        PLANNING_SLOTS.release()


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
    room_id, record = body.get("roomId"), body.get("record")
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
    try:
        planner_args = (catalog, question, history, context.kind if context else None, dialogue)
        hint = {**(scope_hint(context) or {}), **focus}
        plan = _plan(*planner_args, hint or None)
        if _loses_fee_species(plan, context, question):
            if progress:
                progress("plan_query", "按物种重新规划饲养费明细查询")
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
    if not isinstance(plan, dict):
        raise AssistantModelError("模型返回的查询格式无效")
    explicit_continuation = plan.get("continuesPrevious")
    continues = plan.get(
        "continuesPrevious",
        bool(dialogue and dialogue.get("clarification")) or bool(context and "clarification" in plan),
    )
    if not isinstance(continues, bool):
        raise AssistantModelError("模型返回的对话范围无效")
    plan = {key: value for key, value in plan.items() if key != "continuesPrevious"}
    if refresh_actor is not None:
        current = refresh_actor()
        require_account(current)
        if current["id"] != actor["id"]:
            raise PermissionError("会话已变更，请重新发起查询")
        actor = current
    requests = plan.get("queries")
    if "record" in plan:
        if plan.keys() != {"record"}:
            raise AssistantModelError("模型返回多个查询方案，请重新提问")
        if progress:
            progress("read_record", "核对所选记录的最新信息")
        return complete(record_answer(actor, record, plan["record"], room_id, database_path), continues=True)
    if pinned and plan.keys() != {"clarification"}:
        return clarify("请说明要查看所选记录的哪个字段，或移除记录引用以查询其他内容。", continues=True)
    if "followUp" in plan:
        if plan.keys() != {"followUp"} or explicit_continuation is False:
            raise AssistantModelError("模型返回多个查询方案，请重新提问")
        try:
            scope = planned_follow_up(context, plan["followUp"], question, today)
        except Clarification as exc:
            return clarify(str(exc), exc.scope or context, continues=True)
        except QueryError as exc:
            raise AssistantModelError("模型未识别出有效的追问范围，请补充要更改的条件") from exc
        return answer_scope(scope, continues=True)
    if "intent" in plan:
        if requests not in (None, []):
            raise AssistantModelError("模型返回多个查询方案，请重新提问")
        try:
            intent = plan["intent"]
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
        if not isinstance(clarification, str) or not clarification.strip() or len(clarification) > MAX_MESSAGE_LENGTH:
            raise AssistantModelError("模型未返回可用查询，请试着说明范围和要查看的字段")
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
        and any(isinstance(request, dict) and request.get("dataset") == "feeding_fee_monthly" for request in requests)
    ):
        if owner_fee_context and context.person:
            return clarify("请确认这次要核对的月份和关联 IACUC。", context, continues=True)
        return clarify(
            "按实验负责人核对饲养费时，请提供姓名、月份和关联 IACUC。",
            context if owner_fee_context else None,
            continues=continues or owner_fee_context,
        )
    results = run_queries(actor, requests, database_path=database_path, progress=progress, room_id=room_id)
    if progress is not None:
        progress("summarize", "整理查询结果")
    return complete({"answer": _answer(results), "results": results}, continues=continues)
