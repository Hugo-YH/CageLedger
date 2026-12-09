"""Read issued settlement versions without consulting current billing inputs."""

from decimal import Decimal, InvalidOperation

from server_app.domains.workflow.constants import FROZEN_WORKFLOW_STATUSES, QUANTITY_SOURCE_TYPES
from server_app.repositories.billing_snapshot_storage import read_lines_many
from server_app.repositories.billing_statements import list_billing_statement_lines_for_version
from server_app.repositories.workflow_documents import (
    checked_billing_version_payload,
    frozen_workflow_version,
    frozen_workflow_versions,
)


def frozen_statements(conn, keys, source_type):
    """Read full, validated snapshots in batches; retain errors by business key."""
    versions, results = _versions(conn, keys, source_type)
    lines = read_lines_many(conn, [identity for identity, _ in versions.values()])
    for key, (identity, statement) in versions.items():
        detail = lines[identity]
        if isinstance(detail, ValueError):
            results[key] = detail
        else:
            results[key] = _missing_lines_error(statement, source_type, len(detail)) or (statement, detail)
    return results


def frozen_statement_headers(conn, keys, source_type):
    """Validate complete details in small batches, retaining only bill headers."""
    versions, results = _versions(conn, keys, source_type)
    items = list(versions.items())
    for offset in range(0, len(items), 10):
        batch = items[offset : offset + 10]
        details = read_lines_many(conn, [identity for _, (identity, _) in batch], validate_only=True)
        for key, (identity, statement) in batch:
            detail = details[identity]
            if isinstance(detail, ValueError):
                results[key] = detail
            else:
                results[key] = _missing_lines_error(statement, source_type, detail) or statement
        del details, detail
    return results


def _versions(conn, keys, source_type):
    rows = frozen_workflow_versions(conn, keys, source_type, FROZEN_WORKFLOW_STATUSES)
    versions, results = {}, {}
    for key, row in rows.items():
        try:
            versions[key] = (row["version_id"], _statement(row))
        except ValueError as exc:
            results[key] = exc
    return versions, results


def _statement(row):
    if not row["payload"] or row["version_status"] != "active":
        raise ValueError("已发起流程的结算版本缺失，请核查历史记录")
    return checked_billing_version_payload(row, fill_identity=True)["statement"]


def _missing_lines_error(statement, source_type, line_count):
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


def frozen_statement(conn, month, pi, source_type, *, source_id="", iacuc=""):
    row = frozen_workflow_version(
        conn, month, pi, source_type, FROZEN_WORKFLOW_STATUSES, source_id=source_id, iacuc=iacuc
    )
    if row is None:
        return None
    statement = _statement(row)
    lines = list_billing_statement_lines_for_version(conn, row["version_id"])
    missing = _missing_lines_error(statement, source_type, len(lines))
    if missing:
        raise missing
    return statement, lines
