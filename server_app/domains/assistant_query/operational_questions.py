"""Answer supported operational questions from their authoritative read models."""

import re
from dataclasses import dataclass
from datetime import timedelta

from .answers import clarify_scope
from .query import DATASETS, Query, authorize_use, authorized_snapshot, execute_pageable, in_room
from .read_catalog import visible_catalog

_REQUEST_PREFIX = re.compile(r"^(?:(?:请帮我|帮我|请)\s*)?(?:查询|查一下|查看|统计一下|统计|看看|查)?\s*")
_TASK_COUNT = r"(?:(?:还有|有|一共|共)?\s*(?:多少|几)\s*[项个只]?|(?:还)?有哪些)"
_PENDING_QUESTION = re.compile(
    rf"(?P<scope>.*?)\s*(?:{_TASK_COUNT}\s*)?"
    rf"(?:待进驻|待入驻|准备进驻|准备入驻)(?:的)?\s*(?:任务|动物)?"
    rf"(?:\s*{_TASK_COUNT}(?:\s*(?:任务|动物))?)?"
)
_PLANNED_RANGE = re.compile(r"今天|今日|明天|明日|未来\s*(?P<days>[0-9]{1,3}|[一二两三四五六七八九十])\s*天")
_CHINESE_DAYS = {number: index for index, number in enumerate("一二三四五六七八九十", start=1)} | {"两": 2}
_FACILITIES = {
    "珠江新城": ("zhujiang", "珠江新城设施"),
    "生物岛": ("bioisland", "生物岛设施"),
}
_FACILITY = re.compile(r"^(珠江新城|生物岛)(?:设施)?\s*(?:的)?\s*")
_ROOM = re.compile(r"[^？?。，,；;\n]{0,48}(?:饲养间|动物房|房间)[-\sA-Za-z0-9]{0,16}")
_STATUSES = {"pending": "待分配笼位", "reserved": "已预留笼位"}
_GENERIC_FEE_QUESTION = re.compile(
    r"(?P<scope>[^？?。，,；;\n]*?)\s*"
    r"(?:的?\s*(?:总费用|费用总额|费用合计|结算总额|结算金额|总支出)"
    r"(?:(?:一共|总计)?(?:是|有|为)?多少(?:钱|元)?)?"
    r"|(?:一共|总共)?(?:花了?|用了|支出)多少(?:钱|元))"
)
_NAMED_FEE_SOURCE = re.compile(
    r"饲养费|技术服务|报销|单据|结算单|冻结账单|数量统计表|应缴|应付|到账|实收|实缴|在养|待进驻"
)
_FEE_ROOM_SCOPE = re.compile(r"饲养间|动物房|房间")
_FEE_FACILITY_SCOPE = re.compile(r"珠江新城|生物岛|设施")
_TECHNICAL_FEE_QUESTION = ("查技术服务费", "已保存技术服务明细单的金额合计是多少？")


@dataclass(frozen=True)
class _PlacementScope:
    facility: str | None
    facility_label: str | None
    room: str | None
    planned_range: str | None


def _placement_scope(question):
    match = _PENDING_QUESTION.fullmatch(question)
    if not match:
        return None
    scope = match["scope"].strip().removesuffix("的").strip()
    dates = list(_PLANNED_RANGE.finditer(scope))
    planned_range = None
    if dates:
        period = dates[0]
        if len(dates) != 1 or (period.start() and period.end() != len(scope)):
            return None
        planned_range = period[0]
        scope = f"{scope[: period.start()]} {scope[period.end() :]}".strip().removesuffix("的").strip()
        scope = scope.removeprefix("的").strip()
    scope = "" if scope in {"当前", "目前", "现在", "全部", "所有"} else scope

    facility = _FACILITY.match(scope)
    facility_id, facility_label = None, None
    if facility:
        facility_id, facility_label = _FACILITIES[facility[1]]
        scope = scope[facility.end() :].strip()
    if scope and (scope[0], scope[-1]) in {("「", "」"), ("“", "”"), ('"', '"')}:
        scope = scope[1:-1].strip()
        if not scope or len(scope) > 64:
            return None
    elif scope and not _ROOM.fullmatch(scope):
        return None
    return _PlacementScope(facility_id, facility_label, scope or None, planned_range)


def _date_filters(planned_range, today):
    if not planned_range:
        return [], ""
    days = _PLANNED_RANGE.fullmatch(planned_range)["days"]
    if days:
        count = int(days) if days.isascii() else _CHINESE_DAYS[days]
        if not 1 <= count <= 30:
            return [], None
        start, end = today + timedelta(days=1), today + timedelta(days=count)
    else:
        start = end = today if planned_range in ("今天", "今日") else today + timedelta(days=1)
    dates = (
        [{"field": "plannedMoveInDate", "op": "eq", "value": start.isoformat()}]
        if start == end
        else [
            {"field": "plannedMoveInDate", "op": "gte", "value": start.isoformat()},
            {"field": "plannedMoveInDate", "op": "lte", "value": end.isoformat()},
        ]
    )
    label = start.isoformat() if start == end else f"{start.isoformat()} 至 {end.isoformat()}"
    return dates, f"计划入驻日期 {label}"


def _room_filter(run, scope):
    facility = [{"field": "facility", "op": "eq", "value": scope.facility}] if scope.facility else []
    if not scope.room:
        return (
            [{"field": "room.facility", "op": "eq", "value": scope.facility}] if scope.facility else [],
            scope.facility_label or "",
        )
    rooms = run(
        dataset="rooms",
        filters=[*facility, {"field": "name", "op": "eq", "value": scope.room}],
        select=["id", "name"],
        limit=2,
    )["rows"]
    label = f"{scope.facility_label or ''}「{scope.room}」"
    if not rooms:
        return None, f"没有找到名为{label}的饲养间。请核对笼位管理中的完整名称。"
    if len(rooms) > 1:
        ask = "请加上珠江新城或生物岛设施后再查。" if not scope.facility else "请在笼位管理中确认需要查看的饲养间。"
        return None, f"找到多间名为{label}的饲养间。{ask}"
    return [{"field": "roomId", "op": "eq", "value": rooms[0]["id"]}], label


def _present_placement_details(result):
    for row in result["rows"]:
        row["status"] = _STATUSES[row["status"]]
    return {**result, "label": "待进驻任务明细"}


def _placement_answer(run, scope, today):
    date_filters, date_label = _date_filters(scope.planned_range, today)
    if date_label is None:
        return clarify_scope(None, "请把未来的查询范围设为 1 至 30 天。")
    room_filters, room_label = _room_filter(run, scope)
    if room_filters is None:
        return clarify_scope(None, room_label)
    filters = [{"field": "status", "op": "in", "value": list(_STATUSES)}, *date_filters, *room_filters]
    counts = run(
        dataset="placement_tasks",
        filters=filters,
        groupBy=["status"],
        metrics=[
            {"op": "count", "as": "tasks"},
            {"op": "sum", "field": "animalCount", "as": "animals"},
            {"op": "countMissing", "field": "animalCount", "as": "missing"},
        ],
    )["rows"]
    label = "，".join(part for part in (room_label, date_label) if part)
    scope_text = f"{label}，" if label else ""
    if not counts:
        return {"answer": f"{scope_text}没有查到待进驻任务。", "results": []}
    status_counts = {row["status"]: row["tasks"] for row in counts}
    breakdown = "，".join(f"{status} {status_counts.get(key, 0)} 项" for key, status in _STATUSES.items())
    complete = [row["animals"] for row in counts if row["animals"] is not None]
    animal_text = f"已登记 {sum(complete)} 只" if complete else "尚无登记只数"
    missing = sum(row["missing"] for row in counts)
    missing_text = f"，另有 {missing} 项未填只数" if missing else ""
    details = run(
        dataset="placement_tasks",
        filters=filters,
        select=["room.name", "status", "plannedMoveInDate", "iacuc", "pi", "animalCount"],
        orderBy=[{"field": "plannedMoveInDate", "direction": "asc"}],
        present=_present_placement_details,
    )
    date_note = " 日期范围只统计已登记计划日期的任务。" if date_filters else ""
    return {
        "answer": (
            f"{scope_text}共有 {sum(status_counts.values())} 项待进驻任务（{breakdown}）。"
            f"{animal_text}{missing_text}。{date_note}"
        ),
        "results": [details],
    }


def _fee_clarification(question):
    match = _GENERIC_FEE_QUESTION.fullmatch(question)
    if not match or _NAMED_FEE_SOURCE.search(question):
        return None
    scope = match["scope"].strip().removesuffix("的").strip()
    if _FEE_ROOM_SCOPE.search(scope):
        return clarify_scope(
            None, "请确认费用查询口径。技术服务明细可以按设施核对，月度饲养费和报销登记按项目负责人组合查询。"
        )
    if _FEE_FACILITY_SCOPE.search(scope):
        answer = "已保存的技术服务明细可以按设施核对。月度饲养费和报销登记按项目负责人组合查询。"
        questions = (_TECHNICAL_FEE_QUESTION,)
    else:
        answer = "你想核对哪一种金额？饲养费核算、技术服务明细单和报销单登记各有自己的金额口径。"
        questions = (
            ("查饲养费", "按结算规则，饲养费的产生额、单位支持和应缴额各是多少？"),
            _TECHNICAL_FEE_QUESTION,
            ("查报销单登记金额", "单据跟踪中，请按结算流程列出已登记报销单金额。"),
        )
    follow_ups = [{"label": label, "question": f"{scope}{text}"} for label, text in questions]
    if any(len(item["question"]) > 500 for item in follow_ups):
        return None
    return {**clarify_scope(None, answer), "followUps": follow_ups}


def operational_answer(actor, question, today, *, database_path=None, progress=None, clarify_fee=True, room_id=None):
    """Resolve a narrow operational question without using the model."""
    if not isinstance(question, str) or not 0 < len(question) <= 500:
        return None
    question = _REQUEST_PREFIX.sub("", question.strip().rstrip("？?。").strip(), count=1)
    if room_id:
        question = question.removeprefix("这里").removeprefix("的")
    scope = _placement_scope(question)
    if scope is not None:
        with authorized_snapshot(actor, database_path=database_path) as (conn, check_deadline, access):
            catalog = visible_catalog(DATASETS, access)

            def run(*, present=None, **request):
                query = Query(in_room(request, room_id), catalog)
                if present is not None:
                    return execute_pageable(query, conn, check_deadline, {}, access, present=present)
                return query.execute(conn, check_deadline, {})

            if progress is not None:
                progress("read_placement_tasks", "读取待进驻任务")
            return _placement_answer(run, scope, today)
    if clarify_fee and (clarification := _fee_clarification(question)):
        authorize_use(actor, database_path=database_path)
        return clarification
    return None
