"""Compatibility-facing quantity sheet queries backed by the canonical repository."""

from server_app.domains.quantity.paper_attachments import paper_metadata
from server_app.domains.workflow.constants import FROZEN_WORKFLOW_STATUSES
from server_app.repositories.filter_options import filtered_where
from server_app.repositories.quantity_paper_attachments import attachment_rows_for_sheets
from server_app.repositories.quantity_sheets import (
    get_quantity_sheet as get_quantity_sheet_repository,
)
from server_app.repositories.quantity_sheets import (
    list_quantity_sheet_filter_options as list_filter_options_repository,
)
from server_app.repositories.quantity_sheets import (
    list_quantity_sheets_by_month,
    list_quantity_sheets_by_month_iacuc,
    list_quantity_sheets_by_month_pi,
)
from server_app.repositories.quantity_sheets import (
    list_quantity_sheets_page as list_page_repository,
)
from server_app.repositories.workflow_documents import protected_quantity_sheet_ids
from server_app.runtime_logging import log_stage


def _stage(name):
    return log_stage("quantity_read", name, component="quantity_read", slow_only=True)


def list_quantity_sheets_page(conn, filters, *, ids_only=False):
    return list_page_repository(conn, filters, filtered_where, ids_only=ids_only)


def list_quantity_sheet_filter_options(conn, filters, column):
    return list_filter_options_repository(conn, filters, filtered_where, column)


def get_quantity_sheet(conn, sheet_id):
    row = get_quantity_sheet_repository(conn, sheet_id)
    if not row:
        raise LookupError("数量统计表不存在")
    return row


def quantity_sheet_presentation(conn, sheets):
    ids = [sheet["id"] for sheet in sheets]
    with _stage("locks"):
        protected = protected_quantity_sheet_ids(conn, FROZEN_WORKFLOW_STATUSES, sheet_ids=ids)
    with _stage("attachments"):
        attachments = {row["id"]: paper_metadata(row) for row in attachment_rows_for_sheets(conn, ids)}
    return [
        {**sheet, "lockedForSettlement": sheet["id"] in protected, "paperAttachment": attachments.get(sheet["id"])}
        for sheet in sheets
    ]


__all__ = [
    "get_quantity_sheet",
    "list_quantity_sheet_filter_options",
    "list_quantity_sheets_by_month",
    "list_quantity_sheets_by_month_iacuc",
    "list_quantity_sheets_by_month_pi",
    "list_quantity_sheets_page",
    "quantity_sheet_presentation",
]
