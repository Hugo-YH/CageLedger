"""Queue grouped ZIP downloads for selections in the two billing lists."""

import re
from pathlib import Path

from server_app.domains.billing.frozen import frozen_statements
from server_app.domains.quantity.paper_attachments import (
    open_paper_zip,
    pin_paper_zip_attachments,
    statement_paper_attachment_rows,
)
from server_app.pdf import billing_statement_filename
from server_app.pdf.cache import pdf_export_cache
from server_app.repositories.quantity_paper_attachments import attachment_rows_for_sheets
from server_app.shared import clean_text


def _enqueue_paper_zip(rows, user, *, filename, total, write):
    staging = pin_paper_zip_attachments(rows)
    directory = Path(staging.name) if staging is not None else None

    def write_zip(output, progress):
        with open_paper_zip(output, grouped=True, attachment_directory=directory) as archive:
            write(archive, progress)

    try:
        return pdf_export_cache.enqueue_zip(
            owner_id=user["id"],
            filename=filename,
            total=total,
            write=write_zip,
            cleanup=staging.cleanup if staging is not None else None,
        )
    except BaseException:
        if staging is not None:
            staging.cleanup()
        raise


def enqueue_quantity_paper_zip(ids, user, *, connect_db, get_quantity_sheet, validate_permission):
    if not isinstance(ids, list) or not ids:
        raise ValueError("请选择至少一张数量统计表")
    if any(not isinstance(sheet_id, str) or not sheet_id.strip() for sheet_id in ids):
        raise ValueError("数量统计表选择无效")
    sheet_ids = list(dict.fromkeys(sheet_id.strip() for sheet_id in ids))
    with connect_db() as conn:
        conn.execute("BEGIN")
        for sheet_id in sheet_ids:
            validate_permission(user, get_quantity_sheet(conn, sheet_id))
        rows = attachment_rows_for_sheets(conn, sheet_ids)
    if not rows:
        raise LookupError("所选数量统计表均未上传纸质附件")

    def write(archive, progress):
        for index, row in enumerate(rows, start=1):
            archive.add_attachment(row)
            progress(index)

    return _enqueue_paper_zip(rows, user, filename="数量统计表纸质附件 批量下载.zip", total=len(rows), write=write)


def _settlement_scopes(items):
    if not isinstance(items, list) or not items:
        raise ValueError("请选择至少一个饲养费结算项")
    scopes = []
    for item in items:
        if not isinstance(item, dict) or item.get("sourceType") != "quantity_sheet":
            raise ValueError("批量下载附件仅支持饲养费结算项")
        month, pi = item.get("month"), item.get("pi")
        if not isinstance(month, str) or not isinstance(pi, str):
            raise ValueError("请提供有效的结算月份和项目负责人")
        month, pi = clean_text(month), clean_text(pi)
        if not pi or not re.fullmatch(r"[0-9]{4}-(0[1-9]|1[0-2])", month):
            raise ValueError("请提供有效的结算月份和项目负责人")
        scopes.append((month, pi))
    return list(dict.fromkeys(scopes))


def enqueue_settlement_paper_zip(items, user, *, connect_db, generate_statement, validate_permission, render_summary):
    scopes = _settlement_scopes(items)
    packages = []
    with connect_db() as conn:
        conn.execute("BEGIN")
        frozen_by_scope = frozen_statements(conn, scopes, "pi_merged_quantity_sheet")
        for month, pi in scopes:
            scope = {"month": month, "pi": pi, "sourceType": "quantity_sheet", "persist": False}
            document = frozen_by_scope.get((month, pi))
            if isinstance(document, ValueError):
                raise document
            frozen = document is not None
            if document is None:
                document = generate_statement(conn, scope, user)[:2]
            validate_permission(user, document[0])
            rows = statement_paper_attachment_rows(conn, document[0], scope)
            packages.append((scope, document, rows, frozen))

    def write(archive, progress):
        for index, (scope, document, rows, frozen) in enumerate(packages, start=1):
            pi = scope["pi"]
            for row in rows:
                archive.add_attachment(row, pi=pi)
            content = render_summary(scope, document, frozen=frozen)
            archive.add_summary(pi, billing_statement_filename(document[0]), content)
            progress(index)

    return _enqueue_paper_zip(
        (row for _, _, rows, _ in packages for row in rows),
        user,
        filename="饲养费结算资料 批量下载.zip",
        total=len(packages),
        write=write,
    )
