"""Compatibility-facing workflow queries backed by the canonical repository."""

from server_app.domains.reimbursement_ledger.lifecycle import cancel_workflow_obligations
from server_app.repositories.billing_statements import list_billing_statement_line_summaries_for_version
from server_app.repositories.billing_workflows import (
    billing_workflow_detail_item,
    delete_billing_workflow_tree,
    get_billing_version,
    get_billing_workflow,
    get_billing_workflow_by_key,
    get_billing_workflow_detail,
    list_billing_workflow_events,
    list_billing_workflow_versions,
    list_billing_workflows,
)
from server_app.repositories.billing_workflows import (
    list_billing_workflows_by_month as list_billing_workflows_by_month_repository,
)
from server_app.repositories.billing_workflows import (
    list_billing_workflows_page as list_page_repository,
)
from server_app.repositories.workflow_documents import workflow_line_version
from server_app.shared import clean_text

from .constants import FROZEN_WORKFLOW_STATUSES, QUANTITY_SOURCE_TYPES
from .funding_options import current_funding_book_options
from .rules import missing_quantity_statement_lines_error


def list_billing_workflows_page(conn, filters, excluded_status):
    return list_page_repository(conn, filters, clean_text, excluded_status)


def list_billing_workflows_by_month(conn, month):
    return list_billing_workflows_by_month_repository(conn, month)


def _validate_workflow_version_lines(conn, row, *, statement=None):
    if row["source_type"] not in QUANTITY_SOURCE_TYPES or row["workflow_status"] not in FROZEN_WORKFLOW_STATUSES:
        return
    if not row["version_id"]:
        raise ValueError("结算流程的当前版本缺失，请核查历史记录")
    if row["has_lines"]:
        return
    if statement is None:
        version = get_billing_version(conn, row["version_id"], workflow_id=row["workflow_id"])
        if version is None:
            raise ValueError("结算流程的当前版本缺失，请核查历史记录")
        statement = version["statement"]
    error = missing_quantity_statement_lines_error(statement, row["source_type"], 0)
    if error:
        raise error


def get_current_quantity_workflow_statement(conn, workflow_id, version_id):
    row = workflow_line_version(conn, workflow_id, "")
    if row is None or (row["current_version_id"] or "") != version_id:
        raise ValueError("结算流程的当前版本已变更，请刷新后重试")
    if version_id and not row["version_id"]:
        raise ValueError("结算流程的当前版本缺失，请核查历史记录")
    version = get_billing_version(conn, version_id, workflow_id=workflow_id)
    if version_id and version is None:
        raise ValueError("结算流程的当前版本缺失，请核查历史记录")
    statement = version["statement"] if version else None
    _validate_workflow_version_lines(conn, row, statement=statement)
    return statement or {}


def validate_current_billing_statement(conn, statement):
    row = workflow_line_version(conn, statement["workflowId"], statement["id"])
    if row is None or row["version_id"] != row["current_version_id"] or not row["version_id"]:
        raise LookupError("结算单不存在")
    _validate_workflow_version_lines(conn, row)


def list_billing_workflow_lines(conn, workflow_id, version_id=""):
    version_id = clean_text(version_id)
    row = workflow_line_version(conn, workflow_id, version_id)
    if row is None:
        raise LookupError("结算流程不存在")
    if not version_id and not row["current_version_id"]:
        _validate_workflow_version_lines(conn, row)
        return {"workflowId": workflow_id, "versionId": "", "lines": []}
    if not row["version_id"]:
        raise LookupError("该结算流程没有此版本")
    _validate_workflow_version_lines(conn, row)
    return {
        "workflowId": workflow_id,
        "versionId": row["version_id"],
        "lines": list_billing_statement_line_summaries_for_version(conn, row["version_id"]),
    }


def delete_billing_workflow(conn, workflow_id, actor):
    workflow = get_billing_workflow(conn, workflow_id)
    if not workflow:
        raise LookupError("结算流程不存在")
    cancel_workflow_obligations(conn, workflow_id, actor)
    delete_billing_workflow_tree(conn, workflow_id)
    return workflow


__all__ = [
    "billing_workflow_detail_item",
    "current_funding_book_options",
    "delete_billing_workflow",
    "get_billing_version",
    "get_billing_workflow",
    "get_billing_workflow_by_key",
    "get_billing_workflow_detail",
    "get_current_quantity_workflow_statement",
    "list_billing_workflow_events",
    "list_billing_workflow_lines",
    "list_billing_workflow_versions",
    "list_billing_workflows",
    "list_billing_workflows_by_month",
    "list_billing_workflows_page",
    "validate_current_billing_statement",
]
