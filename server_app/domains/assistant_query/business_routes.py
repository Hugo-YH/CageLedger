"""Local aggregation for fully specified business questions.

No user-provided field or literal is interpolated into SQL. Only recognized words may
be consumed. A qualifier such as a person's name, a named facility or a status leaves
a remainder, so the ordinary authorized planner handles the whole question instead.
"""

import re
from dataclasses import dataclass

from .feedback_records import direct_feedback
from .grounding import calendar_periods, period_filters
from .grouped_counts import grouped_object_count
from .model import QueryError
from .returned_forms import returned_form_plan


@dataclass(frozen=True)
class Aggregate:
    dataset: str
    topic: str
    measure: str
    operation: str
    field: str | None = None
    date_field: str | None = None
    dimension: str | None = None
    group_terms: str | None = None


_NUMBER = r"(?:多少(?:个)?|几(?:个)?)"
_RECEIPT = r"实际到货|实际接收|确认接收|接收|签收|到货|收货"
_FEES = r"技术服务费用|技术服务费"
# Remainder words may only express this already-selected operation, or neutral phrasing.
_FILLER = re.compile(
    r"(?:帮我|麻烦|请问|请|给我|看看|查一查|查询|查查|查|核对|统计|汇总|比较|对比|算一算|算算|一下|"
    r"全部|所有|当前|目前|现在|实际|已经|保存|登记|记录|一共|总共|总计|合计|总额|加起来|"
    r"站内|那几次里|"
    r"记了|确认|共有|共|有|过|到了|收到|收了|了|是|的|里|为|呢|吗|多少|\s|[，,。？！?！])"
)


_GROUP_WORDS = re.compile(r"集中在|哪些|分别|各自|各有|各|按|每个|两处|比较|对比|分")


_AGGREGATES = (
    Aggregate(
        "intake_receipts",
        _RECEIPT,
        rf"{_NUMBER}次|接收次数|到货次数|收货次数|签收次数",
        "count",
        date_field="receiptDate",
    ),
    Aggregate("intake_receipts", _RECEIPT, rf"{_NUMBER}笼|笼数|笼卡数", "sum", "cardCount", "receiptDate"),
    Aggregate(
        "technical_service_sheets",
        _FEES,
        r"多少(?:钱|元|金额)?|合计|总额|总计|总共",
        "sum",
        "amount",
        "month",
        "facility",
        r"设施",
    ),
    Aggregate(
        "feedback",
        r"反馈",
        rf"{_NUMBER}条|条数|数量",
        "count",
        date_field="createdAt",
        dimension="module",
        group_terms=r"模块",
    ),
    Aggregate(
        "data_quality_scans",
        r"(?:数据(?:质量)?核查的?(?:历次|各次|那几次)?(?:扫描|批次)|(?:历次|各次)数据(?:质量)?核查)",
        rf"{_NUMBER}条发现|发现(?:条数|数|总数)|发现了?{_NUMBER}条",
        "sum",
        "findingCount",
        "scannedAt",
    ),
)


_TASK_EVENT = re.compile(
    r"(?P<moved>(?:实际|已经|已)(?:进房|入房|入驻|进驻))|(?P<pending>待(?:进房|入房|入驻|进驻))|(?P<plan>计划(?:进房|入房|入驻|进驻))|(?:进房|入房|入驻|进驻)"
)
_TASK_MEASURE = re.compile(r"(?:多少|几)\s*(?:项|条|个|笔)?|任务(?:总数|数量|数|总量)")


def _placement_count(text, periods):
    events = list(_TASK_EVENT.finditer(text))
    if len(events) != 1 or "任务" not in text or not _TASK_MEASURE.search(text):
        return None
    remainder = _TASK_EVENT.sub("", _TASK_MEASURE.sub("", text)).replace("任务", "").replace("全站", "")
    if _FILLER.sub("", remainder):
        return None
    event = events[0].lastgroup
    filters = []
    if event == "moved":
        filters.append({"field": "actualMoveInDate", "op": "notNull"})
    elif event == "pending":
        filters.append({"field": "status", "op": "in", "value": ["pending", "reserved"]})
    if periods:
        if event is None:
            return None  # Both the scheduled and actual events have dates.
        date_field = "actualMoveInDate" if event == "moved" else "plannedMoveInDate"
        filters.extend(period_filters("placement_tasks", date_field, periods[0]))
    return {
        "queries": [{"dataset": "placement_tasks", "filters": filters, "metrics": [{"op": "count", "as": "tasks"}]}]
    }


_SHEETS = re.compile(r"(?:动物)?数量统计表|数量表")
_SHEET_COUNT = re.compile(r"多少(?:张|份|条)?|几[张份条]|张数|份数|记录数")
# These phrases designate the same read scope enforced by the authorized room projection.
# "我负责的房间", an explicitly named room and another account's rooms remain business filters.
_VISIBLE_ROOMS = re.compile(
    r"(?:仅限于?|只(?:看|查|统计)|在|从|按)?"
    r"(?:我(?:现在|当前)?(?:的(?:账号|账户))?|(?:当前|本|我的)(?:登录)?(?:账号|账户|用户))"
    r"(?:的)?(?:能够?|可以|可|有权(?:限)?(?:可以)?)(?:查看|查阅|查询|查到|看到|看见|访问|读取|读到|查|看|见)"
    r"(?:到|见)?(?:的)?(?:所有|全部)?(?:房间|饲养间|数据范围|范围)(?:范围)?(?:之内|以内|里面|里|内|中)?"
)


_SHEET_FILLER = re.compile(
    r"说一下|说下|告诉我|咱们|这边|目前|这次|已经|已保存|已登记|已录入|存下来|保存下来|保存过|留存|录入|只看|只算|数量|总数|张表|份表|张|份|条"
)


def counts_quantity_sheets(question):
    return bool(
        _SHEETS.search(question)
        and re.search(r"(?:几|多少)[张份]|张数|份数", question)
        and not re.search(r"笼卡|单据|报告|明细|条目", question)
    )


_SHEET_COLUMNS = {
    "roomName": r"饲养间(?:名[称字]?)?|房间(?:名[称字]?)?|房号",
    "pi": r"项目负责人|PI",
    "owner": r"实验负责人",
    "manager": r"登记人|填表人",
    "iacuc": r"伦理(?:号|编号)|IACUC(?:编号)?",
    "project": r"项目名(?:称|字)?",
}
_LIST_LANGUAGE = re.compile(
    r"我(?:想|要)|麻烦|帮我|请问|请|问下|列一下|列出|列列|列个|给我|告诉我|只看|只要|只列|看一下|看看|查一下|"
    r"哪(?:些|几个|几间|几位|个|几张|几家|儿)|都有谁|有谁|是谁|分别|什么|叫啥|都叫|清单|名单|列表|名字|名称|"
    r"填(?:写|报)?|登[记录]|记录|留[存过]?|保存|出现|涉及|关联|对应|包含|重复的只列一次|去重|一下|"
    r"这一?期[间内]?|该期间|月份|里面|上面|上头|里头|\s|[的有在过了把都也给出是里表看查列下谁和及与、，,。？！?!：:]"
)


def asks_saved_sheet_metadata(question):
    if not _SHEETS.search(question) or re.search(r"几只|几笼|多少只|多少笼|结余|只数|笼数|费用|饲养费|金额", question):
        return False
    return any(
        re.search(
            r"(?:哪(?:些|几间|几位|几个|个|间)|列出|只要|只列|给我).{0,3}(?:"
            + names
            + r")|(?:"
            + names
            + r")(?:名称|名字|名单|分别)?(?:都有谁|有谁|是谁|是哪|有哪些|叫什么)",
            question,
            re.I,
        )
        for names in _SHEET_COLUMNS.values()
    )


def saved_sheet_projection(question, text, periods):
    """Resolve the metadata users ask to read from saved forms independently of animal balances."""
    if not _SHEETS.search(text) or not re.search(r"哪|谁|列|清单|名单|什么|叫啥|只看|只要|名字|名称", text):
        return None
    rest = _SHEETS.sub("", text)
    fields = []
    for field, names in _SHEET_COLUMNS.items():
        if re.search(names, rest, re.I):
            fields.append(field)
            rest = re.sub(names, "", rest, flags=re.I)
    if not fields or _LIST_LANGUAGE.sub("", rest):
        return None
    query = {"dataset": "quantity_sheets", "select": fields}
    if "去重" in question or "只列一次" in question:
        query = {"dataset": "quantity_sheets", "groupBy": fields}
    if periods:
        try:
            query["filters"] = period_filters("quantity_sheets", "month", periods[0])
        except QueryError:
            return None
    return {"queries": [query]}


def direct_plan(question, catalog, today):
    """Return one lossless aggregation for an unqualified utterance, or defer."""
    visible = {item["id"] for item in catalog["datasets"]}
    periods = calendar_periods(question, today)
    if len(periods) > 1:
        return None
    text = question.replace(periods[0].text, " ", 1) if periods else question
    text = re.sub(r"^\s*(?:请)?把\s*", "", text)
    if re.search(rf"[,，;；？?].*(?:总计|合计|总共|总额).*{_NUMBER}", text):
        # A separate grand total and group subtotals require separate results.
        return None
    if returned := returned_form_plan(text, periods, visible):
        return returned
    if "feedback" in visible and (tickets := direct_feedback(text, periods)):
        return tickets
    if "quantity_sheets" in visible and _SHEETS.search(text):
        sheet_text = _VISIBLE_ROOMS.sub("", text)
        count = _SHEET_COUNT.search(sheet_text)
        if count and not _FILLER.sub(
            "", _SHEET_FILLER.sub("", _SHEETS.sub("", sheet_text[: count.start()] + sheet_text[count.end() :]))
        ):
            scope = {"dataset": "quantity_sheets", "metrics": [{"op": "count", "as": "records"}]}
            if periods:
                try:
                    scope["filters"] = period_filters("quantity_sheets", "month", periods[0])
                except QueryError:
                    return None
            return {"queries": [scope]}
    if "quantity_sheets" in visible and (projection := saved_sheet_projection(question, text, periods)):
        return projection
    if not periods and (grouped := grouped_object_count(question, catalog)):
        return grouped
    if "placement_tasks" in visible and (task := _placement_count(text, periods)):
        return task
    candidates = []
    for rule in _AGGREGATES:
        if rule.dataset not in visible or not re.search(rule.topic, text) or not re.search(rule.measure, text):
            continue
        # Recognize measures before topics: a measure can contain an anchor ("接收次数").
        rest = re.sub(rule.measure, "", text)
        rest = re.sub(rule.topic, "", rest)
        grouped = rule.group_terms and re.search(rule.group_terms, rest)
        if grouped:
            if not _GROUP_WORDS.search(rest):
                continue
            rest = _GROUP_WORDS.sub("", re.sub(rule.group_terms, "", rest))
        if _FILLER.sub("", rest):
            continue
        request = {"dataset": rule.dataset, "metrics": [{"op": rule.operation, "as": "total"}]}
        if rule.field:
            request["metrics"][0]["field"] = rule.field
        if grouped:
            request["groupBy"] = [rule.dimension]
        if periods:
            try:
                request["filters"] = period_filters(rule.dataset, rule.date_field, periods[0])
            except QueryError:
                # Daily fees and whole-sheet fees use different sources.
                continue
        candidates.append({"queries": [request]})
    return candidates[0] if len(candidates) == 1 else None
