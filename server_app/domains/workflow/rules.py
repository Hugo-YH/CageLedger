"""Business stages keep their legacy stored codes for existing documents."""

from decimal import Decimal, InvalidOperation

from .constants import QUANTITY_SOURCE_TYPES, WORKFLOW_STATUS_ARCHIVED, WORKFLOW_STATUS_SENT


def unlock_status(statement):
    previous = statement.get("lockedFromStatus")
    if previous in (WORKFLOW_STATUS_SENT, WORKFLOW_STATUS_ARCHIVED):
        return previous
    return WORKFLOW_STATUS_SENT if statement.get("signedStatementReturned") is False else WORKFLOW_STATUS_ARCHIVED


def missing_quantity_statement_lines_error(statement, source_type, line_count):
    if line_count or source_type not in QUANTITY_SOURCE_TYPES:
        return None
    for field in ("totalAmount", "totalCageDays", "totalAnimalDays"):
        try:
            value = Decimal(str(statement.get(field)))
        except InvalidOperation:
            continue
        if value.is_finite() and value != 0:
            return ValueError("已发起饲养费账单缺少逐日明细，请核查历史记录")
    return None
