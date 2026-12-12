"""Interpret a room's natural-week arrival question using checked reception records."""

import re
from datetime import date, timedelta

from server_app.domains.intake.animal_species import SPECIES_ALIASES, animal_label

from .animal_question import SPECIES_TERMS, mentioned_species
from .answers import clarify_scope
from .arrival_records import arrival_counts, arrival_result
from .grounding import calendar_periods, resolve_room
from .model import QueryError
from .paging import display_page_size, remember_query
from .query import authorized_snapshot

_ARRIVAL = re.compile(
    r"会到|要到|将到|预计.{0,8}(?:到|进|入|转)|实际.{0,6}(?:进驻|入驻|入房|进房|到房)|已(?:经)?(?:到房|入房|进房|转入)|(?:还有|还剩).{0,10}(?:没到|未到|待入|待进)|(?:到房|进房|入房|转入|进驻|入驻).{0,8}(?:动物|几只|几笼|多少)|(?:动物|多少只|几只|几笼).{0,5}(?:要来|会来|要到|到房|进房|转入|入房)|(?:会来|要来|会进|要进).{0,8}(?:多少|几)"
)
_REMAINING = re.compile(
    r"还有.{0,10}(?:没到|未到)|还剩|尚未|还没|未(?:到|入房|进房|进驻|入驻)|待(?:进驻|入驻|进房|入房)"
)
_MOVED = re.compile(r"(?:实际|已经|已).{0,8}(?:到|进房|入房|转入|进驻|入驻)")
_DETAILS = re.compile(r"明细|哪些批次|按批次|看批次|列出批次|查看批次")
_OTHER = re.compile(
    r"伦理|IACUC|批次(?:号|编号|[：:\s]*[A-Za-z0-9０-９])|笼架|笼位|饲养费|巡检|在养|负责人|教授|老师|品系|供应商|检疫|报告|到期|死亡|取材|公鼠|母鼠|雄|雌|取消|删除|修改|写入",
    re.I,
)
_FOLLOW = re.compile(
    r"那么|那|换成|改为|改查|只查|只看|换|再看|看|请问|呢|吧|的|有|多少|几|只|笼|个|动物|当前房间|房间|饲养间|设施|全部|所有|物种|按|继续|查|这里|珠江新城|生物岛|[？?，,。\s]|[A-Za-z]?\d{1,8}"
)
_TASK_RECORD = re.compile(r"任务|(?:入房|进驻|入驻|转移|转入|调房)记录")
_RECORD_COUNT = re.compile(r"(?:多少|几)\s*[条项笔次]|(?:记录|任务)总?数")
_ANIMAL_QUANTITY = re.compile(r"几[只笼]|多少(?:只|笼|动物)|动物.{0,3}(?:只数|数量)|笼数|只数")
_MODE_LABEL = {"all": "预计转入", "moved": "实际入房", "remaining": "仍待入房"}
_ALLOWED_CONTEXT = {"weekStart", "roomId", "roomText", "facility", "mode", "detail", "species"}


def _context(value):
    if value is None:
        return {}
    if not isinstance(value, dict) or value.keys() - _ALLOWED_CONTEXT or "weekStart" not in value:
        raise QueryError("房间到达查询范围无效")
    for key in ("roomId", "roomText", "facility"):
        if key in value and (not isinstance(value[key], str) or not 0 < len(value[key]) <= 128):
            raise QueryError("房间查询条件无效")
    try:
        week = date.fromisoformat(value["weekStart"])
        valid_week = week.weekday() == 0 and week.isoformat() == value["weekStart"] and 1 < week.year < 9999
    except (ValueError, TypeError):
        valid_week = False
    if not valid_week or value.get("mode", "all") not in tuple(_MODE_LABEL):
        raise QueryError("到达统计日期或口径无效")
    if "detail" in value and not isinstance(value["detail"], bool):
        raise QueryError("到达明细选项无效")
    if "species" in value and value["species"] not in tuple(SPECIES_ALIASES):
        raise QueryError("到达统计物种无效")
    return value


def _model(intent, question):
    if not isinstance(intent, dict) or intent.get("kind") != "room_arrivals":
        raise QueryError("房间到达意图无效")
    if intent.keys() - {"kind", "roomText", "periodText", "species", "mode", "detail"}:
        raise QueryError("到达查询包含不支持的条件")
    for key in ("roomText", "periodText"):
        if key in intent and (not isinstance(intent[key], str) or not intent[key] or intent[key] not in question):
            raise QueryError("房间和日期必须引用本次提问")
    if "mode" in intent and intent["mode"] not in tuple(_MODE_LABEL):
        raise QueryError("入房统计口径无效")
    if "species" in intent and (
        not isinstance(intent["species"], str) or intent["species"] not in mentioned_species(question)
    ):
        raise QueryError("物种条件与提问不符")
    if "detail" in intent and type(intent["detail"]) is not bool:
        raise QueryError("明细选项无效")
    return intent


def _is_short_followup(question, periods):
    text = question
    for period in periods:
        text = text.replace(period.text, "")
    text = SPECIES_TERMS.sub("", text)
    for expression in (_DETAILS, _REMAINING, _MOVED):
        text = expression.sub("", text)
    return not _FOLLOW.sub("", text).strip()


def _choice(label, question, **options):
    return {"label": label, "question": question, "continuesPrevious": True, **options}


def _natural_week(period):
    return period.bound is None and period.start.weekday() == 0 and period.end - period.start == timedelta(days=6)


def _reply(conn, deadline, access, room, week, context, today):
    mode = context["mode"]
    page_size = display_page_size.get()
    amounts, issues, batches, rows, targets = arrival_counts(
        conn, deadline, {"id": room.id, "name": room.name}, week, mode, context.get("species"), limit=page_size
    )
    source_week = week - timedelta(days=7)
    basis = {
        "all": f"按 {source_week} 至 {week - timedelta(days=1)} 实际接收并分配到该房间的饲养动物统计。",
        "remaining": f"按 {week} 至 {week + timedelta(days=6)} 计划入房、目前仍待分配或已预留的笼卡统计。",
        "moved": "按已入房任务的实际入驻日期统计。",
    }[mode]
    label = (animal_label(context["species"]) or "") if context.get("species") else "动物"
    week_end = week + timedelta(days=6)
    title = f"{room.name}（{week.month} 月 {week.day} 日至 {week_end.month} 月 {week_end.day} 日）"
    noun = _MODE_LABEL[mode]
    missing = [f"{count} 批的{field}待核对" for field, count in sorted(issues.items())]
    if mode == "all" and week - timedelta(days=1) >= today:
        missing.append(f"来源周截至 {today} 尚未结束，后续接收会改变预计数量")
    known = []
    if amounts.known_cages:
        known.append(f"{amounts.cages} 笼")
    if amounts.known_animals:
        known.append(f"{amounts.animals} 只")
    if known:
        qualifier = "，已核实" if missing else "共"
        totals_due = [unit for unit in ("笼数", "只数") if issues[unit]]
        limit = f"，{'、'.join(totals_due)}总计待核实" if totals_due else ""
        answer = f"{title}{noun}{label}{qualifier} {'、'.join(known)}{limit}。"
    elif batches or missing:
        answer = f"{title}{noun}{label}的数量待核对。"
    else:
        answer = f"{title}没有查到{noun}的{label}。"
    detail = context.get("detail", False)
    results = []
    if rows:
        result = arrival_result(rows, targets, batches, 0, page_size)
        if result["nextOffset"] is not None:
            scope = {key: context[key] for key in ("roomId", "weekStart", "mode", "species") if key in context}
            token = remember_query({"roomArrivals": scope, "limit": page_size}, access, None)
            if token:
                result["page"] = {"token": token, "offset": 0, "previousOffset": None}
        results.append(result)
        results.append(
            {
                "dataset": "room_arrivals",
                "label": f"{room.name}已核实小计",
                "grain": "所选房间及目标周的全部关联批次",
                "columns": [
                    {"key": "batches", "label": "关联批次数", "type": "integer"},
                    {"key": "cages", "label": "已核实笼数（笼）", "type": "integer"},
                    {"key": "animals", "label": "已核实只数（只）", "type": "integer"},
                ],
                "rows": [
                    {
                        "batches": batches,
                        "cages": amounts.cages if amounts.known_cages else None,
                        "animals": amounts.animals if amounts.known_animals else None,
                    }
                ],
                "nextOffset": None,
            }
        )
    completeness = ("partial" if known else "unknown") if missing else ("complete" if batches else "empty")
    period = f"目标周 {week} 至 {week_end}"
    if mode == "all":
        period += f"，接收周 {source_week} 至 {week - timedelta(days=1)}"
    items = [
        {
            "label": noun + field,
            "unit": unit,
            "basis": rule,
            "period": period,
            **({"resultIndexes": [1, 0]} if results else {}),
        }
        for field, unit, rule in (
            ("笼数", "笼", "逐次核对实际接收笼卡和进驻任务，只汇入可归属该房间的笼数。"),
            ("只数", "只", "汇总来源仍有效、可归属该房间的人工接收登记明细。"),
        )
    ]
    follow = []
    if rows and not detail:
        follow.append(_choice("看批次明细", "有哪些批次？"))
    if mode != "remaining":
        follow.append(_choice("看待入房", "还有多少没到？"))
    if mode != "moved":
        follow.append(_choice("看实际入房", "实际入房多少？"))
    return {
        "answer": answer,
        "arrivalContext": context,
        "results": results,
        "followUps": follow[:2],
        "evidence": {
            "basis": basis,
            "items": items,
            "completeness": completeness,
            "missing": missing,
            "detailMode": "expanded" if detail else "collapsed",
        },
    }


def room_arrival_answer(
    actor, question, today, *, arrival_context=None, room_id=None, database_path=None, progress=None, intent=None
):
    previous = _context(arrival_context)
    planned = _model(intent, question) if intent is not None else {}
    if (_TASK_RECORD.search(question) or _RECORD_COUNT.search(question)) and not _ANIMAL_QUANTITY.search(question):
        return None
    if _OTHER.search(question):
        if intent is not None:
            raise QueryError("该条件需要使用其他业务查询")
        return None
    periods = calendar_periods(question, today)
    species = mentioned_species(question)
    follow = bool(previous) and _is_short_followup(question, periods)
    standalone = _ARRIVAL.search(question) and re.search(r"多少|几[笼只]|数量|笼数|只数|批次|动物|明细", question)
    # Named-room follow-ups can only be recognized from the current authorized
    # directory; never inherit the previous room simply because a label is unknown.
    named_reply = (
        previous
        and len(question) <= 128
        and ((previous.get("roomText") and previous["roomText"] in question) or question.rstrip("？?。").endswith("呢"))
    )
    if intent is None and not (standalone or follow or named_reply):
        return None
    if (
        intent is None
        and not follow
        and (
            "待进驻任务" in question
            or (re.search(r"待[进入]驻", question) and not any(_natural_week(p) for p in periods))
        )
    ):
        return None
    with authorized_snapshot(actor, database_path=database_path) as (conn, deadline, access):
        room_text = planned.get("roomText")
        # This route already established the room-arrival subject. The resolver
        # still checks identifier context, visibility and conflicts with the page.
        room = resolve_room(
            conn,
            access,
            question,
            room_id=room_id,
            room_text=room_text,
            arrival_subject=bool(standalone or follow or intent),
        )
        if named_reply and not follow:
            names = [room.name, *(option["name"] for option in room.choices)]
            follow = any(
                name and name in question and _is_short_followup(question.replace(name, ""), periods) for name in names
            )
        if intent is None and not (standalone or follow):
            return None
        prior = previous if follow else {}
        if len(periods) > 1 or (periods and not _natural_week(periods[0])):
            return clarify_scope(None, "要查看哪一个自然周的入房情况？")
        if planned.get("periodText") and (not periods or planned["periodText"] != periods[0].text):
            raise QueryError("入房日期范围与提问不一致")
        if not periods and re.search(r"月|季度|天|日|\d{4}[-/]", question):
            return clarify_scope(None, "要查看哪一个自然周的入房情况？")
        week = (
            periods[0].start
            if periods
            else (date.fromisoformat(prior["weekStart"]) if prior else today - timedelta(days=today.weekday()))
        )
        mode = (
            "remaining"
            if _REMAINING.search(question)
            else "moved"
            if _MOVED.search(question)
            else "all"
            if _ARRIVAL.search(question)
            else prior.get("mode", "all")
        )
        if planned.get("mode", mode) != mode:
            raise QueryError("入房统计口径与提问不一致")
        if len(species) > 1:
            return clarify_scope(None, "要查看哪一种动物的入房数量？")
        kind = next(iter(species), prior.get("species"))
        if "全部" in question or "所有物种" in question:
            kind = None
        detail = bool(_DETAILS.search(question) or planned.get("detail") or (follow and prior.get("detail")))
        context = {"weekStart": week.isoformat(), "mode": mode, "detail": detail}
        if kind:
            context["species"] = kind
        if follow and not room.mentioned and not room.clarification:
            # A bare replacement code in an existing room discussion must not fall
            # back to the old room if the new code is absent from the visible directory.
            replacement = re.fullmatch(
                r"(?:那|换成|改查)?\s*([A-Za-z]?[0-9０-９]{3,6})\s*(?:的)?(?:呢)?[？?。 ]*", question
            )
            if replacement:
                room = resolve_room(conn, access, question, room_id=room_id, room_text=replacement[1])
            elif prior.get("roomText") and not prior.get("roomId"):
                room = resolve_room(conn, access, question, room_id=room_id, room_text=prior["roomText"])
            elif not room_id and prior.get("roomId"):
                room = resolve_room(conn, access, question, room_id=prior["roomId"])
        if room.clarification or not room.id:
            choices = []
            if room.choices:
                for option in room.choices:
                    facility = {"bioisland": "生物岛", "zhujiang": "珠江新城"}.get(
                        option["facility"], option["facility"]
                    )
                    text = f"{facility}的{option['name']}"
                    choices.append(
                        _choice(
                            "切换到" + text if room.conflict else text,
                            text + "呢？",
                            **({"clearRoom": True} if room.conflict else {}),
                        )
                    )
                if len({choice["question"] for choice in choices}) != len(choices):
                    return {
                        **clarify_scope(None, "这些饲养间的设施和名称相同，请在笼位管理选择具体房间后再查。"),
                        "arrivalContext": context,
                    }
                # Retain the spoken label for a typed facility-only answer.
                spoken_code = re.search(r"[0-9０-９]+", question)
                context["roomText"] = room_text or (spoken_code[0] if spoken_code else room.choices[0]["name"])
            return {
                **clarify_scope(None, room.clarification or "想查看哪个饲养间的入房情况？"),
                "arrivalContext": context,
                "followUps": choices,
            }
        context["roomId"] = room.id
        if progress:
            progress("read_business_data", "核对接收、登记及进驻记录")
        return _reply(conn, deadline, access, room, week, context, today)
