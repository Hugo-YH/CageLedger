"""Local aggregation for fully specified business questions.

No user-provided field or literal is interpolated into SQL. Only recognized words may
be consumed. A qualifier such as a person's name, a named facility or a status leaves
a remainder, so the ordinary authorized planner handles the whole question instead.
"""

import re
from dataclasses import dataclass

from .grounding import calendar_periods, period_filters
from .grouped_counts import grouped_object_count
from .model import QueryError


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
