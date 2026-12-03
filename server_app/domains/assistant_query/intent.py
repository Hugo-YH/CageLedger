"""Validate the scope of supported business questions and resolve months locally."""

import re
from dataclasses import dataclass, replace
from datetime import date, datetime
from zoneinfo import ZoneInfo

from server_app.domains.iacuc.rules import is_valid_iacuc_number, normalize_iacuc_number
from server_app.domains.intake.animal_species import requested_species
from server_app.repositories.person_names import split_person_names

from .animal_period import explicit_ledger_period, planned_ledger_period, read_ledger_period
from .animal_question import (
    ANIMAL_SOURCES,
    animal_source,
    animal_source_choice,
    count_metric_reply,
    count_term,
    explicit_count_metric,
    explicit_person_role,
    explicit_person_roles,
    is_person_reference,
    is_subject_reference,
    mentioned_species,
    person_role_reply,
    source_reply,
)
from .feeding_fee import MAX_MONTHS
from .model import QueryError

KINDS = {"current_animals", "feeding_fee"}
PERSON_ROLES = {"pi": "项目负责人", "owner": "实验负责人"}
FEE_METRIC_REPLIES = {
    "产生额": "grossAmount",
    "产生饲养费": "grossAmount",
    "应缴": "payableAmount",
    "应缴额": "payableAmount",
    "应缴饲养费": "payableAmount",
    "单位支持": "supportAmount",
    "单位支持额": "supportAmount",
}
DETAILS = {"room", "missing"}
SHANGHAI = ZoneInfo("Asia/Shanghai")
MONTH_TOKEN = re.compile(
    r"([0-9]{4})\s*年\s*([0-9]{1,2})\s*月|(?<![\d-])([0-9]{4})-([0-9]{2})(?![\d-])|([0-9]{1,2})\s*月"
)
SHORT_RANGE = re.compile(r"(?<![0-9-])((?:[0-9]{4}\s*年\s*)?[0-9]{1,2})(\s*(?:至|到|[-~～—–])\s*)(?=[0-9]{1,2}\s*月)")
RECENT = re.compile(r"(?:过去|最近|近)\s*([0-9一二两三四五六七八九十]+)\s*个?\s*(?:完整的?)?\s*(?:自然)?月")
THIS_MONTH = re.compile(r"本月|这个月|当月")
LAST_MONTH = re.compile(r"(?<!上)(上上|上)(?:一?个)?月")
RELATIVE_YEARS = {"去年": -1, "今年": 0, "明年": 1}
TO_DATE = re.compile(r"至今|截至(?:今天|今日|现在)|到(?:今天|今日|现在)")
DAY_TOKEN = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}\s*月\s*[0-9]{1,2}\s*[日号]")
PERIOD_HINT = re.compile(r"年|月|季|春|夏|秋|冬")
EXPLICIT_MONTH = r"(?:(?:[0-9]{4}\s*年|去年|今年|明年)\s*)?[0-9]{1,2}\s*月|[0-9]{4}-[0-9]{2}"
EXPLICIT_PERIOD = rf"(?:{EXPLICIT_MONTH})(?:\s*(?:至|到|[-~～—–、，,]|和|及)\s*(?:{EXPLICIT_MONTH}))*"
FEE_FOLLOW_UP_PERIOD = re.compile(
    rf"(?:{EXPLICIT_PERIOD}|{RECENT.pattern}|{THIS_MONTH.pattern}|{LAST_MONTH.pattern})(?:\s*(?:{TO_DATE.pattern}))?"
)
PROJECT_ACTION = re.compile(
    r"(?:那[就么]?|再|改为)?\s*(?:只?看|只?查)\s*(?:伦理(?:编号)?[:：]?\s*)?([A-Za-z0-9][A-Za-z0-9._-]{1,63})[？?。]?"
)
DETAIL_ACTIONS = {
    "按房间看": "room",
    "按房间查看": "room",
    "按饲养间查看": "room",
    "查看未填数量的笼位": "missing",
    "看看未填数量的笼位": "missing",
}


class Clarification(ValueError):
    """A supported question leaves a material business scope unresolved."""

    def __init__(self, message, scope=None):
        super().__init__(message)
        self.scope = scope


def business_today():
    return datetime.now(SHANGHAI).date()


def _name(value, *, limit=100):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise QueryError("助手查询范围无效")
    return value.strip()


def _principal_name(value):
    value = re.sub(r"\s*(?:的)?(?:课题组|研究组|团队|组)$", "", value).strip()
    return re.sub(r"\s*(?:教授|老师|博士|先生|女士)$", "", value).strip()


def _project(value):
    code = normalize_iacuc_number(_name(value, limit=64))
    if not is_valid_iacuc_number(code):
        raise QueryError("请提供有效的 IACUC 编号")
    return code


def _month_index(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}", value):
        raise QueryError("请使用 YYYY-MM 格式指定月份")
    try:
        month = date.fromisoformat(value + "-01")
    except ValueError as exc:
        raise QueryError("请提供有效的月份") from exc
    return month.year * 12 + month.month - 1


def _month_key(index):
    return f"{index // 12:04d}-{index % 12 + 1:02d}"


def _number(value):
    if value.isascii() and value.isdecimal():
        return int(value)
    digits = {key: number for number, key in enumerate("零一二三四五六七八九")}
    digits["两"] = 2
    if value in digits:
        return digits[value]
    parts = value.split("十")
    if len(parts) == 2 and all(not part or part in digits for part in parts):
        return 10 * digits.get(parts[0], 1) + digits.get(parts[1], 0)
    raise Clarification("请说明要查询最近几个完整自然月。")


def _explicit_months(question, today):
    question = SHORT_RANGE.sub(r"\1月\2", question)
    previous, end_of_previous = None, 0
    values = set()
    for match in MONTH_TOKEN.finditer(question):
        year, month, iso_year, iso_month, bare_month = match.groups()
        separator = question[end_of_previous : match.start()].strip()
        relative_year = RELATIVE_YEARS.get(separator[-2:])
        if relative_year is not None:
            separator = separator[:-2].rstrip()
        is_range = previous is not None and bool(re.fullmatch(r"\s*(?:至|到|[-~～—–])\s*", separator))
        requested_year = year or iso_year
        if not requested_year:
            if relative_year is not None:
                requested_year = today.year + relative_year
            elif previous is not None:
                requested_year = previous // 12
            else:
                requested_year = today.year
        month_value = int(month or iso_month or bare_month)
        index = _month_index(f"{int(requested_year):04d}-{month_value:02d}")
        if is_range:
            if previous > index and bare_month and relative_year is None:
                index += 12
            if previous > index or index - previous >= MAX_MONTHS:
                raise Clarification(f"请按顺序指定起止月份，一次最多查询 {MAX_MONTHS} 个月。")
            values.update(range(previous, index))
        values.add(index)
        previous, end_of_previous = index, match.end()
    if len(values) > MAX_MONTHS:
        raise Clarification(f"一次最多查询 {MAX_MONTHS} 个饲养费月份。")
    return tuple(_month_key(index) for index in sorted(values))


def fee_period(question, today):
    current = today.year * 12 + today.month - 1
    if DAY_TOKEN.search(question):
        raise Clarification("请指定完整月份。如需核算到今天，请询问「本月至今」。")
    recent = RECENT.search(question)
    if recent:
        count = _number(recent.group(1))
        if count < 1 or count > MAX_MONTHS:
            raise Clarification(f"请指定 1 至 {MAX_MONTHS} 个完整自然月。")
        anchor = question[: recent.start()] + question[recent.end() :]
        if (
            TO_DATE.search(anchor)
            or THIS_MONTH.search(anchor)
            or LAST_MONTH.search(anchor)
            or MONTH_TOKEN.search(anchor)
        ):
            raise Clarification("请选择最近几个完整自然月，或直接指定起止月份和本月至今等范围。")
        return tuple(_month_key(index) for index in range(current - count, current)), None
    months = _explicit_months(question, today)
    if TO_DATE.search(question):
        if not THIS_MONTH.search(question) and months != (_month_key(current),):
            raise Clarification("截至今日的累计核算请查询本月至今，其他期间请指定完整月份。")
        if months and months != (_month_key(current),):
            raise Clarification("请明确是查完整月份还是本月至今。")
        return (_month_key(current),), today
    if months:
        return months, None
    last_month = LAST_MONTH.search(question)
    if THIS_MONTH.search(question):
        if last_month:
            raise Clarification("请用具体月份说明要一起查询的范围。")
        return (_month_key(current),), None
    if last_month:
        return (_month_key(current - len(last_month.group(1))),), None
    raise Clarification("请告诉我要查哪些月份，例如「过去三个月」「上月」或「本月至今」。")


def _planned_fee_period(value, question, today, scope=None):
    if not isinstance(value, dict) or value.keys() - {"text", "startMonth", "endMonth", "throughToday"}:
        raise QueryError("模型返回的饲养费期间无效")
    text = _name(value.get("text"), limit=100)
    if text not in question or not (PERIOD_HINT.search(text) or MONTH_TOKEN.search(text)):
        raise Clarification("请确认要查询饲养费的起止月份。")
    if DAY_TOKEN.search(question):
        raise Clarification("请指定完整月份。如需核算到今天，请询问「本月至今」。")
    start, end = (_month_index(value.get(key)) for key in ("startMonth", "endMonth"))
    current = today.year * 12 + today.month - 1
    through_today = value.get("throughToday", False)
    if not isinstance(through_today, bool) or not 0 <= end - start < MAX_MONTHS or end > current:
        raise QueryError("模型返回的饲养费期间无效")
    if through_today and not (start == end == current and TO_DATE.search(text)):
        raise Clarification("请确认是查完整月份还是本月至今。")
    if FEE_FOLLOW_UP_PERIOD.fullmatch(SHORT_RANGE.sub(r"\1月\2", text)):
        if scope is not None and (follow_up_scope := _fee_text_follow_up(scope, text, today)) is not None:
            return follow_up_scope.months, follow_up_scope.cutoff
        return fee_period(text, today)
    return tuple(_month_key(index) for index in range(start, end + 1)), today if through_today else None


@dataclass(frozen=True)
class Scope:
    kind: str
    person: str
    group: str | None = None
    iacuc: str | None = None
    months: tuple[str, ...] = ()
    cutoff: date | None = None
    detail: str | None = None
    species: str | None = None
    source: str | None = None
    person_role: str | None = None
    ledger_period: str | None = None
    room_id: str | None = None  # Effective room filter in the current read snapshot.
    spoken_room_id: str | None = None  # Only rooms explicitly named in the conversation are inherited.
    fee_metric: str | None = None
    count_metric: str | None = None
    compare_sources: bool = False  # Both sources were requested in this turn.

    def payload(self):
        return {
            "kind": self.kind,
            **({"person": self.person} if self.person else {}),
            **({"personRole": self.person_role} if self.person_role else {}),
            **({"group": self.group} if self.group else {}),
            **({"iacuc": self.iacuc} if self.iacuc else {}),
            **({"months": list(self.months)} if self.months else {}),
            **({"cutoff": self.cutoff.isoformat()} if self.cutoff else {}),
            **({"detail": self.detail} if self.detail else {}),
            **({"species": self.species} if self.species else {}),
            **({"source": self.source} if self.source else {}),
            **({"roomId": self.spoken_room_id} if self.spoken_room_id else {}),
            **({"ledgerPeriod": self.ledger_period} if self.ledger_period else {}),
            **({"feeMetric": self.fee_metric} if self.fee_metric else {}),
            **({"countMetric": self.count_metric} if self.count_metric else {}),
        }


def _base_scope(value, optional):
    if not isinstance(value, dict) or value.keys() - {
        "kind",
        "person",
        "personRole",
        "group",
        "iacuc",
        "countMetric",
        *optional,
    }:
        raise QueryError("助手查询范围无效")
    kind = value.get("kind")
    if not isinstance(kind, str) or kind not in KINDS:
        raise QueryError("助手查询类型无效")
    person = _principal_name(_name(value["person"])) if value.get("person") is not None else ""
    person_role = value.get("personRole")
    if "personRole" in value and (not isinstance(person_role, str) or person_role not in PERSON_ROLES):
        raise QueryError("负责人角色无效")
    group = _name(value["group"]) if "group" in value else None
    if group and group != person and _principal_name(group) == person:
        group = None
    if (person and split_person_names(person) != (person,)) or (
        person and person_role != "owner" and group and person not in split_person_names(group)
    ):
        raise QueryError("请提供明确的负责人姓名或项目负责人组合")
    return Scope(
        kind,
        person,
        group,
        _project(value["iacuc"]) if "iacuc" in value else None,
        person_role=person_role,
        count_metric=_count_metric(kind, value["countMetric"]) if "countMetric" in value else None,
    )


def planned_scope(value, question, history, today, *, previous_question=None):
    if not isinstance(value, dict):
        raise QueryError("助手查询范围无效")
    if len(explicit_person_roles(question)) > 1:
        raise Clarification("请确认按项目负责人还是实验负责人查询。")
    # Role selection comes from the user's current wording, not a planner assumption.
    value = {field: content for field, content in value.items() if field != "personRole"}
    raw_person = value.get("person")
    person = _principal_name(_name(raw_person)) if raw_person is not None else None
    role = explicit_person_role(question, person)
    if not role and previous_question and person and person in previous_question:
        role = explicit_person_role(previous_question, person)
    if role:
        value["personRole"] = role
    if person and is_subject_reference(person):
        raise Clarification("请说明指的是哪位负责人或哪个课题组。")
    scope = _base_scope(value, ("species", "period", "ledgerPeriod", "source", "sourceText", "feeMetric"))
    if "feeMetric" in value:
        scope = replace(scope, fee_metric=_fee_metric(scope.kind, value["feeMetric"]))
    user_text = "\n".join((*history, previous_question or "", question))
    if any(value not in user_text for value in (scope.person, scope.group, scope.iacuc) if value):
        raise Clarification("请确认负责人姓名。如需按项目查询，请同时提供 IACUC 编号。")
    named_animal = count_term(question) if scope.kind == "current_animals" else None
    species = requested_species(named_animal)
    if named_animal and species is None and named_animal not in {"动物", "实验动物"}:
        raise Clarification("请明确要统计的物种。如果问的是某个品系，请写明完整名称和查询范围。")
    if value.get("species") is not None:
        selected = _grounded_species(value["species"], user_text)
        if species and species != selected:
            raise Clarification("提问中的物种和查询范围不一致，请确认要统计的物种。")
        species = selected
    scope = replace(scope, species=species)
    if scope.kind == "feeding_fee":
        if {"ledgerPeriod", "source", "sourceText"} & value.keys():
            raise Clarification("月度饲养费按负责人组合和月份核算。请确认查询范围。")
        try:
            if "period" in value:
                period = value["period"]
                text = period.get("text") if isinstance(period, dict) else None
                period_question = (
                    previous_question
                    if previous_question
                    and isinstance(text, str)
                    and text not in question
                    and text in previous_question
                    else question
                )
                months, cutoff = _planned_fee_period(period, period_question, today)
            else:
                months, cutoff = fee_period(question, today)
        except Clarification as exc:
            if not previous_question or "period" in value:
                raise Clarification(str(exc), scope) from exc
            try:
                months, cutoff = fee_period(previous_question, today)
            except Clarification:
                raise Clarification(str(exc), scope) from exc
        return replace(scope, months=months, cutoff=cutoff)
    if "period" in value:
        raise QueryError("当前在养查询不能指定饲养费期间")
    planned_source = value.get("source")
    if "source" in value and (not isinstance(planned_source, str) or planned_source not in ANIMAL_SOURCES):
        raise QueryError("模型返回的动物数量来源无效")
    source, both_named = animal_source_choice(question)
    if not both_named and "sourceText" in value and planned_source and _name(value["sourceText"], limit=80) in question:
        source = source or planned_source
    if scope.count_metric is None and explicit_count_metric(question) == "cages":
        scope = replace(scope, count_metric="cages")
    scope = replace(scope, source=source, compare_sources=both_named)
    try:
        period = (
            planned_ledger_period(value["ledgerPeriod"], user_text, today)
            if "ledgerPeriod" in value
            else explicit_ledger_period(question, today)
        )
    except QueryError as exc:
        raise Clarification(str(exc), scope) from exc
    if period:
        scope = replace(scope, ledger_period=period, source="quantity_sheets")
        if animal_source(question) == "cage_map":
            raise Clarification("历史在养数量按已保存的数量统计表核对。请回复「按数量统计表」继续。", scope)
    elif RECENT.search(question) or re.search(r"昨天|上月|上个月|去年", question):
        raise Clarification("请说明要查看的台账日期，例如「10月30日」。", scope)
    return scope


def read_context(value, today):
    if value is None:
        return None
    scope = _base_scope(
        value, ("months", "cutoff", "detail", "species", "source", "ledgerPeriod", "feeMetric", "roomId")
    )
    if "roomId" in value:
        if scope.kind != "current_animals":
            raise QueryError("该查询不接受饲养间条件")
        scope = replace(scope, spoken_room_id=_name(value["roomId"], limit=128))
    if "feeMetric" in value:
        scope = replace(scope, fee_metric=_fee_metric(scope.kind, value["feeMetric"]))
    if "species" in value:
        species = requested_species(_name(value["species"], limit=40))
        if species is None:
            raise QueryError("物种查询范围无效")
        scope = replace(scope, species=species)
    months = value.get("months", [])
    cutoff, detail = value.get("cutoff"), value.get("detail")
    if scope.kind == "current_animals":
        if (
            months
            or cutoff is not None
            or (detail is not None and (not isinstance(detail, str) or detail not in DETAILS))
        ):
            raise QueryError("在养查询的追问范围无效")
        source = value.get("source")
        if source is not None and (not isinstance(source, str) or source not in ANIMAL_SOURCES):
            raise QueryError("动物数量查询的物种或来源无效")
        if source == "quantity_sheets" and detail:
            raise QueryError("数量统计表的追问范围无效")
        ledger_period = read_ledger_period(value["ledgerPeriod"], today) if "ledgerPeriod" in value else None
        if ledger_period and (detail or source != "quantity_sheets"):
            raise QueryError("历史在养数量需按数量统计表查询")
        return replace(scope, detail=detail, source=source, ledger_period=ledger_period)
    if (
        not isinstance(months, list)
        or ("months" in value and not 1 <= len(months) <= MAX_MONTHS)
        or detail is not None
        or {"source", "ledgerPeriod"} & value.keys()
    ):
        raise QueryError("饲养费的追问月份无效")
    months = tuple(_month_key(index) for index in sorted({_month_index(value) for value in months}))
    if cutoff is not None:
        try:
            end = date.fromisoformat(cutoff)
        except (TypeError, ValueError) as exc:
            raise QueryError("饲养费截止日期无效") from exc
        if cutoff != end.isoformat() or end > today or months != (cutoff[:7],):
            raise QueryError("饲养费截止日期与月份不一致")
        return replace(scope, months=months, cutoff=end)
    return replace(scope, months=months)


def follow_up(scope, action):
    if scope is None or not isinstance(action, dict) or len(action) != 1:
        raise QueryError("助手追问操作无效")
    key, value = next(iter(action.items()))
    if key == "countMetric":
        return replace(
            scope,
            count_metric=_count_metric(scope.kind, value),
            detail=None if scope.detail == "missing" else scope.detail,
        )
    if key == "personRole" and isinstance(value, str) and value in PERSON_ROLES:
        if value == "pi" and scope.group and scope.person not in split_person_names(scope.group):
            raise Clarification("当前项目负责人组合与该姓名不符，请重新指定要查的范围。")
        return replace(scope, person_role=value)
    if key == "group":
        group = _name(value)
        if scope.person_role != "owner" and scope.person not in split_person_names(group):
            raise QueryError("负责人组合与查询范围不一致")
        return replace(scope, group=group)
    if key == "iacuc":
        return replace(scope, iacuc=_project(value))
    if key == "source" and scope.kind == "current_animals" and isinstance(value, str) and value in ANIMAL_SOURCES:
        if scope.ledger_period and value == "cage_map":
            raise Clarification("历史在养数量按已保存的数量统计表核对。查看当前笼位请另问当前在养。", scope)
        return replace(scope, source=value, detail=None)
    if key == "month" and scope.kind == "feeding_fee" and value in scope.months:
        return replace(scope, months=(value,))
    if (
        key == "detail"
        and scope.kind == "current_animals"
        and scope.source != "quantity_sheets"
        and isinstance(value, str)
        and value in DETAILS
    ):
        return replace(scope, source="cage_map", detail=value)
    raise QueryError("助手追问操作无效")


def _fee_text_follow_up(scope, question, today):
    question = question.strip()
    period = re.sub(r"^(?:那[就么]?|改为)?\s*(?:再\s*)?(?:只?看|只?查|查询)?\s*", "", question)
    period = re.sub(r"\s*(?:的|呢)?\s*[？?。]*$", "", period).strip()
    period = period.replace("月份", "月")
    if (match := MONTH_TOKEN.fullmatch(period)) and (month := match.group(5)):
        matches = [value for value in scope.months if value[5:] == f"{int(month):02d}"]
        if len(matches) == 1:
            return replace(scope, months=(matches[0],), cutoff=None)
        if len(matches) > 1:
            raise Clarification("上次查询中有多个同月记录，请写明年份。")
    if not FEE_FOLLOW_UP_PERIOD.fullmatch(SHORT_RANGE.sub(r"\1月\2", period)):
        return None
    try:
        months, cutoff = fee_period(period, today or business_today())
    except QueryError as exc:
        raise Clarification(str(exc)) from exc
    return replace(scope, months=months, cutoff=cutoff)


def _grounded_species(value, text):
    species = requested_species(_name(value, limit=40))
    if species is None or species not in mentioned_species(text):
        raise Clarification("请确认要统计的物种，例如兔、小鼠或猴。")
    return species


def text_follow_up(scope, question, *, today=None):
    if scope is None:
        return None
    # Exact dimension-only replies refine either standard query. Compound requests go to the model.
    fragment = re.sub(r"^(?:那(?:么|就)?\s*)?(?:换成|换为|改查|改看|只看|只查)?\s*", "", question.strip())
    fragment = re.sub(r"(?:的)?(?:呢|吧)?[？?。！!]*$", "", fragment).strip()
    if fragment in {"全部物种", "所有物种", "全部动物", "所有动物"}:
        return replace(scope, species=None)
    if species := requested_species(fragment):
        return replace(scope, species=species)
    if scope.kind == "feeding_fee" and re.fullmatch(
        r"(?:那|其中)?(?:实际)?(?:应缴|要交|要付|应付|该交|支持额|减免额|自付)(?:的)?(?:金额|多少钱|多少)?", fragment
    ):
        return explicit_fee_metric_scope(scope, fragment)
    if scope.kind == "feeding_fee" and fragment in FEE_METRIC_REPLIES:
        return replace(scope, fee_metric=FEE_METRIC_REPLIES[fragment])
    if person_role := person_role_reply(question):
        return follow_up(scope, {"personRole": person_role})
    if scope.kind == "feeding_fee" and (fee := _fee_text_follow_up(scope, question, today)) is not None:
        return fee
    if scope.kind == "current_animals":
        if metric := count_metric_reply(question):
            return follow_up(scope, {"countMetric": metric})
        if source := source_reply(question):
            return follow_up(scope, {"source": source})
        try:
            period = explicit_ledger_period(question, today or business_today(), scope.ledger_period, reply=True)
        except QueryError as exc:
            raise Clarification(str(exc), scope) from exc
        if period:
            return replace(scope, ledger_period=period, source="quantity_sheets", detail=None)
        text = re.sub(r"^(?:那[就么]?|再)\s*", "", question).rstrip("？?。")
        if text in DETAIL_ACTIONS:
            if scope.source == "quantity_sheets":
                raise Clarification("数量统计表按整表记录结余。查看笼位缺项或按房间的实时只数，请回复「按笼位图」。")
            return follow_up(scope, {"detail": DETAIL_ACTIONS[text]})
    if (match := PROJECT_ACTION.fullmatch(question)) and is_valid_iacuc_number(match.group(1)):
        return follow_up(scope, {"iacuc": match.group(1)})
    return None


def planned_follow_up(scope, value, question, today):
    if scope is None or not isinstance(value, dict):
        raise QueryError("缺少可继续查询的范围")
    allowed = {"person", "personRole", "iacuc", "group", "species"}
    allowed.update(
        {"period", "feeMetric"} if scope.kind == "feeding_fee" else {"source", "detail", "ledgerPeriod", "countMetric"}
    )
    if value.keys() - allowed:
        raise QueryError("模型返回的追问操作无效")
    if "person" in value:
        person = _principal_name(_name(value["person"]))
        if is_person_reference(person) and scope.person:
            person = scope.person
        elif is_subject_reference(person):
            raise Clarification("请说明指的是哪位负责人，或选中要查询的饲养间。", scope)
        elif not person or person not in question or split_person_names(person) != (person,):
            raise QueryError("请提供明确的负责人姓名")
        if person != scope.person:
            scope = replace(
                scope, person=person, group=None, iacuc=None, person_role=explicit_person_role(question, person)
            )
    for key in ("iacuc", "group"):
        if key in value and _name(value[key]) not in question:
            raise QueryError("追问中缺少所选的项目或负责人组合")
    if "period" in value:
        months, cutoff = _planned_fee_period(value["period"], question, today, scope)
        scope = replace(scope, months=months, cutoff=cutoff)
    if "feeMetric" in value:
        scope = replace(scope, fee_metric=_fee_metric(scope.kind, value["feeMetric"]))
    if "ledgerPeriod" in value and value["ledgerPeriod"] is None:
        scope = replace(scope, ledger_period=None, source=None, detail=None)
    elif "ledgerPeriod" in value:
        period = planned_ledger_period(value["ledgerPeriod"], question, today, scope.ledger_period)
        scope = replace(scope, ledger_period=period, source="quantity_sheets", detail=None)
    if "species" in value and value["species"] is None:
        scope = replace(scope, species=None)
    elif "species" in value:
        scope = replace(scope, species=_grounded_species(value["species"], question))
    for key in ("personRole", "iacuc", "group", "source", "countMetric", "detail"):
        if key in value:
            scope = follow_up(scope, {key: value[key]})
    return scope


def _count_metric(kind, value):
    if kind != "current_animals" or value not in ("animals", "cages"):
        raise QueryError("在养数量的统计单位无效")
    return value


_BILL_METRICS = {
    "payableAmount": r"应(?:缴|付|交|承担)|(?:需要|应当|应该|应|还得|还要|得|需|要|该)[缴付交]|"
    r"(?:实际)?[缴付交掏](?:多少钱?|几元|几块)|自付|自掏|自担|自己(?:承担|负担|出|掏)",
    "supportAmount": r"单位支持|中心支持|支持(?:额|了多少|多少)|支持金额|减免(?:额|金额|了多少|多少)|单位补贴",
    "grossAmount": r"产生(?:的)?(?:额|金额|费用|饲养费|了多少|多少)|(?:减免|支持)前(?:的)?(?:金额|费用|饲养费)|原始(?:金额|费用)",
}
_PAID_FEE = re.compile(
    r"已(?:经|实际)?[缴付交]|(?:实际)?[缴付交](?:费)?了|(?:实缴|实付|到账|入账|付款凭证|缴款记录)|"
    r"实际(?:支付|缴纳|付出|交了|缴了|付了)(?!需|要|应)"
)


def explicit_fee_metric_scope(scope, question):
    if scope.kind != "feeding_fee":
        return scope
    if _PAID_FEE.search(question):
        raise Clarification(
            "饲养费账单登记的是应缴、产生额和单位支持。核实实际支付金额需要相应的付款或到账记录。", scope
        )
    # Something explicitly asked in this turn wins over an inherited focus or a
    # mistaken model hint. Support deducted before a payable is a basis, not a second total.
    text = re.sub(
        r"(?:扣除|扣掉|减去|减掉|扣完|扣了)(?:单位|中心)?(?:的)?(?:支持(?:额|金额)?|减免(?:额|金额)?)(?:以后|之后|后)?",
        "",
        question,
    )
    metrics = {key for key, pattern in _BILL_METRICS.items() if re.search(pattern, text)}
    if len(metrics) == 1:
        return replace(scope, fee_metric=metrics.pop())
    if len(metrics) > 1:
        return replace(scope, fee_metric=None)
    return scope


def _fee_metric(kind, value):
    if kind != "feeding_fee" or value not in ("grossAmount", "supportAmount", "payableAmount"):
        raise QueryError("饲养费金额口径无效")
    return value


def resume_intent(scope, value, question, today):
    """An intent describing a continuation cannot erase conditions already confirmed."""
    changes = {
        key: item
        for key, item in value.items()
        if key != "kind" and (item is not None or key in {"species", "ledgerPeriod"})
    }
    repeated = {
        "person": scope.person,
        "personRole": scope.person_role,
        "group": scope.group,
        "iacuc": scope.iacuc,
        "species": scope.species,
        "source": scope.source,
        "countMetric": scope.count_metric,
    }
    if "person" in changes and _principal_name(_name(changes["person"])) == scope.person:
        changes.pop("person")
    if changes.get("species") is not None and requested_species(_name(changes["species"], limit=40)) == scope.species:
        changes.pop("species")
    changes = {key: item for key, item in changes.items() if key not in repeated or item != repeated[key]}
    for key, confirmed in (("period", scope.months), ("ledgerPeriod", scope.ledger_period)):
        period = changes.get(key)
        if (
            confirmed
            and isinstance(period, dict)
            and isinstance(period.get("text"), str)
            and period["text"] not in question
        ):
            changes.pop(key)
    if role := explicit_person_role(question):
        changes["personRole"] = role
    return planned_follow_up(scope, changes, question, today) if changes else scope
