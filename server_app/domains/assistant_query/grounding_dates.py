"""Bind the business calendar to the correct event fields in planned queries."""

import re
from calendar import monthrange
from datetime import date, timedelta

from .model import QueryError
from .query import DATASETS

# These are dates of business events. Update timestamps are only relevant when the user asks about updates.
_EVENTS = {
    "intake_receipts": (("计划|预计.*进驻", "plannedMoveInDate"), ("接收|到货|收货|签收", "receiptDate")),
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
    if period.bound:
        day, op = period.cutoff, period.bound
        if spec.kind == "month":
            if period.start.day != 1 or period.end.day != monthrange(period.end.year, period.end.month)[1]:
                raise QueryError("月份汇总无法按单日界线筛选，请使用逐日明细")
            return [{"field": field, "op": op, "value": day.isoformat()[:7]}]
        if spec.kind == "date":
            return [{"field": field, "op": op, "value": day.isoformat()}]
        # Timestamp comparisons must use the Shanghai business day across all stored UTC offsets.
        try:
            boundary = day + timedelta(days={"gt": 1, "lt": -1}.get(op, 0))
        except OverflowError as exc:
            raise QueryError("所选业务日超出可查询范围") from exc
        bounds = [boundary.isoformat(), None] if op in {"gt", "gte"} else [None, boundary.isoformat()]
        return [{"field": field, "op": "during", "value": bounds}]
    if spec.kind == "month":
        if period.start.day != 1 or period.end.day != monthrange(period.end.year, period.end.month)[1]:
            raise QueryError("月份汇总无法核对这段日期，请使用逐日明细")
        if (period.start.year, period.start.month) == (period.end.year, period.end.month):
            return [{"field": field, "op": "eq", "value": period.start.isoformat()[:7]}]
        return [
            {"field": field, "op": "gte", "value": period.start.isoformat()[:7]},
            {"field": field, "op": "lte", "value": period.end.isoformat()[:7]},
        ]
    return [{"field": field, "op": "during", "value": [period.start.isoformat(), period.end.isoformat()]}]


def _matches_period(predicates, period, *, monthly):
    if period.bound:
        op, day = period.bound, period.cutoff
        bound = day.isoformat()[:7] if monthly else day.isoformat()
        accepted = [(op, bound)]
        if not monthly:
            try:
                edge = (day + timedelta(days={"gt": 1, "lt": -1}.get(op, 0))).isoformat()
            except OverflowError:
                return False
            lower = op in {"gt", "gte"}
            accepted.extend([("gte" if lower else "lte", edge), ("during", [edge, None] if lower else [None, edge])])
        return all((f.get("op"), f.get("value")) in accepted for f in predicates)
    start, end = period.start.isoformat(), period.end.isoformat()
    after = (period.end + timedelta(days=1)).isoformat() if period.end < date.max else ""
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
