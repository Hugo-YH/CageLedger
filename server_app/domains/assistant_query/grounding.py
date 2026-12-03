"""Resolve room references and business calendar periods before asking for a query."""

import re
import unicodedata
from dataclasses import dataclass
from datetime import date, timedelta

from .model import QueryError
from .query import DATASETS, authorized_snapshot
from .read_catalog import visible_catalog

_WEEK = re.compile(
    r"(?P<offset>上上|下下|这|本|上|下)(?:一个|个|一)?(?:自然)?(?:星期|礼拜|周)"
    r"(?P<day>一(?!共|般|样|起|定|直|批|组|半)|[二三四五六]|日(?!常)|天|末)?"
    r"(?:(?:至|到)(?:周|星期|礼拜)(?P<end_day>[一二三四五六日天]))?(?P<to_date>至今|到(?:今天|今日|现在)|截[至止](?:今天|今日|目前|现在))?"
)
_MONTH = re.compile(
    r"(?P<offset>上上|下下|这|本|上|下)(?:一个|个|一)?月"
    r"(?:(?P<day>[0-9]{1,2})[日号]|(?P<last>最后一天))?(?P<to_date>至今|到(?:今天|今日|现在)|截[至止](?:今天|今日|目前|现在))?"
)
_DAY = re.compile(r"前天|昨天|昨日|今天|今日|明天|明日|后天")
_OFFSETS = {"上上": -2, "上": -1, "这": 0, "本": 0, "下": 1, "下下": 2}
_DAYS = {"前天": -2, "昨天": -1, "昨日": -1, "今天": 0, "今日": 0, "明天": 1, "明日": 1, "后天": 2}
_ROOM_TOKEN = re.compile(r"(?<![\w.-])[a-z0-9]+(?:[-.][a-z0-9]+)*(?![\w.-])", re.ASCII)
_ROOM_WORD = r"(?:饲养间|动物房|饲养房|房间|房号)"
_OTHER_ID = re.compile(
    r"(?:批次|申请单?|采购单?|订单|iacuc|伦理|笼架|笼位|笼卡|编号|笼号|项目)(?:号|编号|代码|为|是)?[\s:：#-]*$"
)
_NOT_ROOM_UNIT = re.compile(r"\s*(?:年|月|日|号批次|元|只|笼(?!位|架|卡)|个笼|张|条|天|周|小时|分钟|%|％)")
_FACILITIES = {"zhujiang": "珠江新城", "bioisland": "生物岛"}


@dataclass(frozen=True)
class Period:
    text: str
    start: date
    end: date


def relative_periods(question, today):
    """Resolve the full stated period; a named weekday is one date, not the whole week."""
    ranges = []
    for match in _WEEK.finditer(question):
        monday = today - timedelta(days=today.weekday()) + timedelta(weeks=_OFFSETS[match["offset"]])
        day = match["day"]
        if day == "末":
            start, end = monday + timedelta(days=5), monday + timedelta(days=6)
        elif day:
            start = end = monday + timedelta(days="一二三四五六日".index(day.replace("天", "日")))
        else:
            start, end = monday, monday + timedelta(days=6)
        if match["end_day"]:
            end = monday + timedelta(days="一二三四五六日".index(match["end_day"].replace("天", "日")))
        if end >= start:
            ranges.append((match, Period(match[0], start, min(today, end) if match["to_date"] else end)))
    for match in _MONTH.finditer(question):
        idx = today.year * 12 + today.month - 1 + _OFFSETS[match["offset"]]
        year, month = divmod(idx, 12)
        next_year, next_month = divmod(idx + 1, 12)
        start, end = date(year, month + 1, 1), date(next_year, next_month + 1, 1) - timedelta(days=1)
        if match["day"]:
            try:
                start = end = start.replace(day=int(match["day"]))
            except ValueError:
                continue
        elif match["last"]:
            start = end
        if not re.match("初|底|中旬|上旬|下旬|之前|以前|以后|之后", question[match.end() :]):
            ranges.append((match, Period(match[0], start, min(today, end) if match["to_date"] else end)))
    for match in _DAY.finditer(question):
        if any(outer.start() <= match.start() < outer.end() for outer, _ in ranges):
            continue
        target = today + timedelta(days=_DAYS[match[0]])
        ranges.append((match, Period(match[0], target, target)))
    return tuple(period for _, period in sorted(ranges, key=lambda part: part[0].start()))


@dataclass(frozen=True)
class RoomResolution:
    id: str | None = None
    name: str | None = None
    facility: str | None = None
    mentioned: bool = False
    clarification: str | None = None
    choices: tuple = ()
    conflict: bool = False


def _norm(value):
    return unicodedata.normalize("NFKC", value).casefold().strip()


def _contains_room_name(text, name):
    if not name or name not in text:
        return False
    left = r"(?<![a-z0-9])" if name[0].isascii() and name[0].isalnum() else ""
    right = r"(?![a-z0-9])" if name[-1].isascii() and name[-1].isalnum() else ""
    return bool(re.search(left + re.escape(name) + right, text))


def _room_tokens(text):
    tokens = []
    for match in _ROOM_TOKEN.finditer(text):
        before, after = text[: match.start()], text[match.end() :]
        explicit = bool(re.search(_ROOM_WORD + r"(?:号|编号|为|是)?[\s:：#]*$", before) or re.match(_ROOM_WORD, after))
        if not explicit and (_OTHER_ID.search(before) or _NOT_ROOM_UNIT.match(after) or match[0].startswith("iacuc")):
            continue
        token = match[0]
        if not explicit and not (
            re.fullmatch(r"[0-9]{3,6}", token) or (re.search(r"[a-z]", token) and re.search(r"[0-9]", token))
        ):
            continue
        tokens.append((token, explicit))
    return tokens


def _room_aliases(name):
    code = re.search(r"[a-z0-9]+(?:[-.][a-z0-9]+)*$", name)
    number = re.search(r"[0-9]+$", name)
    return {name, *(m[0] for m in (code, number) if m)}


def resolve_room(conn, access, question, *, room_id=None, room_text=None):
    text = _norm(question)
    literal = _norm(room_text) if room_text else None
    tokens = _room_tokens(text)
    if literal:
        if (
            literal in text
            and re.fullmatch(r"[a-z]*[0-9]+", literal)
            and not any(token == literal for token, _ in tokens)
        ):
            literal = None
        else:
            tokens = [(literal, True)]
    facilities = {key for key, label in _FACILITIES.items() if label in text}
    tokens_set = {token for token, _ in tokens}
    may_mention_name = bool(re.search(r"房|室|饲养间|动物间|笼位|巡检|进驻|入驻|接收|到货|入房", text))
    if not (tokens_set or room_id or may_mention_name):
        return RoomResolution()

    def mentioned(name):
        if not name:
            return False
        name = _norm(name)
        if name in tokens_set or (
            may_mention_name and not literal and not name.isascii() and _contains_room_name(text, name)
        ):
            return True
        return bool(_room_aliases(name) & tokens_set)

    catalog = visible_catalog({"rooms": DATASETS["rooms"]}, access)
    conn.create_function("assistant_room_mention", 1, mentioned, deterministic=True)
    rooms = [
        dict(row)
        for row in conn.execute(
            f"SELECT id, name, facility FROM ({catalog['rooms'].source}) WHERE id = ? OR assistant_room_mention(name)",
            (room_id,),
        )
    ]
    page = next((r for r in rooms if r["id"] == room_id), None)
    if room_id and page is None:
        return RoomResolution(clarification="所选饲养间不可用，请移除或重新选择饲养间。")
    if facilities:
        rooms = [r for r in rooms if r["facility"] in facilities]
    matches = []
    if not literal:
        # Include saved names such as “屏障动物间”. Codes and numbers have separate identifier boundaries.
        names = [
            _norm(r["name"])
            for r in rooms
            if r.get("name")
            and not _norm(r["name"]).isascii()
            and _contains_room_name(text, _norm(r["name"]))
            and len(_norm(r["name"])) > 1
        ]
        if names:
            for name in set(names):
                if not any(name != other and name in other for other in names):
                    matches.extend(r for r in rooms if _norm(r["name"]) == name)
    if not matches:
        for token, explicit in tokens:
            candidates = [r for r in rooms if token in _room_aliases(_norm(r["name"]))]
            room_business = bool(re.search(r"房|空位|笼位|巡检|分配|入驻|进驻|来.*动物|到.*动物", text))
            if not candidates and (explicit or room_business):
                return RoomResolution(
                    mentioned=True, clarification="当前可查范围内没有匹配的饲养间，请核对房号或名称。"
                )
            matches.extend(candidates)
    if not matches:
        if page:
            return RoomResolution(page["id"], page["name"], page["facility"])
        return RoomResolution()
    choices = tuple({r["id"]: r for r in matches}.values())
    if len(choices) > 1 and page and any(r["id"] == page["id"] for r in choices) and len(tokens) <= 1:
        choices = (page,)
    if len(choices) > 1:
        facilities = list(dict.fromkeys(_FACILITIES.get(r["facility"], r["facility"]) for r in choices))
        scope = "、".join(facilities) if len(facilities) > 1 else "、".join(r["name"] for r in choices[:5])
        return RoomResolution(
            mentioned=True, choices=choices, clarification=f"匹配到多间可查饲养间，请选择要查的范围（{scope}）。"
        )
    choice = choices[0]
    if page and choice["id"] != page["id"]:
        return RoomResolution(
            page["id"],
            page["name"],
            page["facility"],
            True,
            f"当前范围是「{page['name']}」。要查看「{choice['name']}」，请先移除或切换当前饲养间。",
            choices,
            True,
        )
    return RoomResolution(choice["id"], choice["name"], choice["facility"], True, choices=choices)


@dataclass(frozen=True)
class QuestionGrounding:
    room: RoomResolution
    periods: tuple[Period, ...]
    question: str

    @property
    def room_id(self):
        return self.room.id

    @property
    def clarification(self):
        return self.room.clarification

    @property
    def hints(self):
        hints = {}
        if self.room.mentioned and self.room.id:
            hints["currentRoom"] = True
        if self.periods:
            hints["calendarPeriods"] = [
                {"text": p.text, "start": p.start.isoformat(), "end": p.end.isoformat()} for p in self.periods
            ]
        return hints

    @property
    def follow_ups(self):
        if not self.clarification:
            return []
        if self.room.conflict:
            return [{"label": "切换饲养间查询", "question": self.question, "clearRoom": True}]
        facilities = list(dict.fromkeys(choice["facility"] for choice in self.room.choices))
        return [
            {"label": label, "question": f"{label}设施，{self.question}"}
            for facility in facilities
            if (label := _FACILITIES.get(facility))
            and len(facilities) > 1
            and len(self.question) + len(label) + 3 <= 500
        ]

    def apply(self, requests):
        if not isinstance(requests, list) or len(requests) > 4:
            raise QueryError("查询计划格式无效")
        covered = set()
        prepared = [_scope_filters(request, self, covered) for request in requests]
        if set(self.periods) - covered:
            raise QueryError("查询尚未覆盖提问中的全部日期范围")
        return prepared


def ground_question(actor, question, today, *, room_id=None, database_path=None):
    with authorized_snapshot(actor, database_path=database_path) as (conn, _, access):
        room = resolve_room(conn, access, question, room_id=room_id)
    return QuestionGrounding(room, relative_periods(question, today), question)


# These are dates of business events. Update timestamps are only relevant when the user asks about updates.
_EVENTS = {
    "intake_receipts": (("计划|预计.*进驻", "plannedMoveInDate"), ("接收|到货", "receiptDate")),
    "intake_batches": (("预约", "intakeDate"),),
    "reception_registrations": (("确认|登记", "confirmedAt"),),
    "reception_registration_lines": (("接收|到货", "receipt.receiptDate"), ("确认|登记", "registration.confirmedAt")),
    "placement_tasks": (
        ("已(?:经)?(?:进驻|入驻|入房)|实际(?:进驻|入驻|入房)", "actualMoveInDate"),
        ("计划|预[计留]|待(?:进驻|入驻)", "plannedMoveInDate"),
        ("接收|到货", "receipt.receiptDate"),
    ),
    "occupancies": (("结束|出笼|离开", "endDate"), ("进驻|入驻", "startDate")),
    "inspections": (("巡检", "submittedAt"),),
    "inspection_findings": (("复查", "recheckDueDate"), ("结案", "resolvedAt"), ("巡检", "inspection.submittedAt")),
    "inspection_finding_events": (("处置|事件", "at"),),
    "quarantine_batches": (("完成", "completedAt"), ("检疫", "businessDate")),
    "quarantine_tests": (("采样", "samplingDate"), ("检测|复检", "testDate")),
    "quarantine_reports": (("报告|出具", "issuedDate"),),
    "technical_service_rows": (("服务", "date"),),
    "quantity_rows": (("变动|统计|登记", "date"),),
    "feedback": (("反馈|提交", "createdAt"),),
    "audit_events": (("日志|操作", "at"),),
    "iacuc_projects": (("到期|失效", "projectEndDate"),),
}


def _field(dataset, path):
    spec = DATASETS.get(dataset)
    if not spec or not isinstance(path, str):
        return None
    parts = path.split(".")
    for relation in parts[:-1]:
        link = spec.relations.get(relation)
        if not link or link.many:
            return None
        spec = DATASETS[link.dataset]
    return spec.fields.get(parts[-1])


def _temporal(dataset, path):
    field = _field(dataset, path)
    return field and (field.kind in ("date", "month") or field.label.endswith("时间"))


def _requested_event(dataset, question):
    spec = DATASETS.get(dataset)
    for word, name in (("更新", "updatedAt"), ("上传", "createdAt")):
        if spec and word in question and name in spec.fields:
            return name
    return next((name for pattern, name in _EVENTS.get(dataset, ()) if re.search(pattern, question)), None)


def period_filters(dataset, field, period):
    spec = _field(dataset, field)
    if not spec:
        raise QueryError("查询日期字段与业务事件不符")
    if spec.kind == "month":
        if period.start.day != 1 or (period.end + timedelta(days=1)).day != 1:
            raise QueryError("月份汇总无法核对这段日期，请使用逐日明细")
        if (period.start.year, period.start.month) == (period.end.year, period.end.month):
            return [{"field": field, "op": "eq", "value": period.start.isoformat()[:7]}]
        return [
            {"field": field, "op": "gte", "value": period.start.isoformat()[:7]},
            {"field": field, "op": "lte", "value": period.end.isoformat()[:7]},
        ]
    return [{"field": field, "op": "during", "value": [period.start.isoformat(), period.end.isoformat()]}]


def _matches_period(predicates, period, *, monthly):
    start, end = period.start.isoformat(), period.end.isoformat()
    after = (period.end + timedelta(days=1)).isoformat()
    if monthly:
        start, end, after = start[:7], end[:7], after[:7]
    for predicate in predicates:
        value, op = predicate.get("value"), predicate.get("op")
        if op == "during" and value == [start, end]:
            continue
        if op == "gte" and value == start or op == "lte" and value == end or op == "lt" and value == after:
            continue
        if op == "eq" and start == end and value == start:
            continue
        return False
    return True


def _scope_filters(request, scope, covered):
    if (
        not isinstance(request, dict)
        or not isinstance(request.get("dataset"), str)
        or request["dataset"] not in DATASETS
    ):
        raise QueryError("查询计划格式无效")
    dataset = request["dataset"]
    filters = request.get("filters", [])
    if not isinstance(filters, list) or not all(
        isinstance(f, dict) and isinstance(f.get("field"), str) for f in filters
    ):
        raise QueryError("查询条件格式无效")
    if scope.room.mentioned and scope.room.id:
        # The backend binds the stable room ID. A planner may repeat the user's bare room code as a name.
        room_fields = {"roomId", "room.name", "room.id", "roomName"}
        if dataset == "rooms":
            room_fields |= {"id", "name"}
        for condition in filters:
            if condition.get("field") in room_fields:
                value = condition.get("value")
                if condition.get("op") not in ("eq", "contains") or not isinstance(value, str):
                    raise QueryError("房间筛选与已确认的房间范围冲突")
                normalized = _norm(value)
                if normalized not in {_norm(scope.room.id), *_room_aliases(_norm(scope.room.name))}:
                    raise QueryError("房间筛选与已确认的房间范围冲突")
        filters = [f for f in filters if f.get("field") not in room_fields]
    if not scope.periods:
        return {**request, "filters": filters} if filters != request.get("filters", []) else request
    if related := request.get("whereRelated"):
        if not isinstance(related, list):
            raise QueryError("关联筛选格式无效")
        nested = []
        related_coverage = set()
        for item in related:
            if not isinstance(item, dict) or not isinstance(item.get("relation"), str):
                raise QueryError("关联筛选格式无效")
            relation = DATASETS[dataset].relations.get(item["relation"])
            conditions = item.get("filters", [])
            if not relation or not isinstance(conditions, list) or not all(isinstance(f, dict) for f in conditions):
                raise QueryError("关联筛选格式无效")
            if any(_temporal(relation.dataset, f.get("field")) for f in conditions):
                inner = QuestionGrounding(RoomResolution(), scope.periods, scope.question)
                dated = _scope_filters({"dataset": relation.dataset, "filters": conditions}, inner, related_coverage)
                nested.append({**item, "filters": dated["filters"]})
            else:
                nested.append(item)
        covered.update(related_coverage)
        request = {**request, "whereRelated": nested}
        if related_coverage and not any(_temporal(dataset, f.get("field")) for f in filters):
            return {**request, "filters": filters}
    if dataset in {"intake_batches", "receptions"} and re.search(r"实际(?:接收|到货)|已接收|接收了", scope.question):
        raise QueryError("实际接收期间须按逐次接收的实际到货日期核对")
    predicates = [f for f in filters if _temporal(dataset, f.get("field")) and f.get("op") not in ("isNull", "notNull")]
    fields = {f["field"] for f in predicates}
    expected = _requested_event(dataset, scope.question)
    if expected and fields and fields != {expected} and len(scope.periods) == 1:
        raise QueryError("查询使用的日期与提问所指业务事件不同")
    if len(fields) > 1:
        # Preserve distinct events (for instance sampling this week and testing next week).
        for field in fields:
            selected = [f for f in predicates if f["field"] == field]
            periods = [
                p for p in scope.periods if _matches_period(selected, p, monthly=_field(dataset, field).kind == "month")
            ]
            if len(periods) != 1:
                raise QueryError("日期条件无法唯一对应所问的业务期间")
            filters = [f for f in filters if f not in selected] + period_filters(dataset, field, periods[0])
            covered.add(periods[0])
        return {**request, "filters": filters}
    field = expected or next(iter(fields), None)
    if not field and all(_MONTH.fullmatch(period.text) for period in scope.periods):
        months = [key for key, spec in DATASETS[dataset].fields.items() if spec.kind == "month"]
        field = months[0] if len(months) == 1 else None
    if not field:
        raise QueryError("请在查询中选择能核对所问期间的业务日期字段")
    periods = [
        p for p in scope.periods if _matches_period(predicates, p, monthly=_field(dataset, field).kind == "month")
    ]
    if len(periods) != 1:
        raise QueryError("日期筛选与已确认的业务日历范围不一致")
    covered.add(periods[0])
    return {
        **request,
        "filters": [f for f in filters if f not in predicates] + period_filters(dataset, field, periods[0]),
    }
