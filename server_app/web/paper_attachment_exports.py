"""Queue grouped ZIP downloads for selections in the two billing lists."""

import re

from server_app.domains.billing.frozen import frozen_statements
from server_app.domains.quantity.paper_attachments import open_paper_zip, statement_paper_attachment_rows
from server_app.pdf import billing_statement_filename, render_billing_statement_pdf
from server_app.pdf.cache import pdf_export_cache
from server_app.repositories.quantity_paper_attachments import attachment_rows_for_sheets
from server_app.shared import clean_text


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

    def write(output, progress):
        with open_paper_zip(output, grouped=True) as archive:
            for index, row in enumerate(rows, start=1):
                archive.add_attachment(row)
                progress(index)

    return pdf_export_cache.enqueue_zip(
        owner_id=user["id"], filename="数量统计表纸质附件 批量下载.zip", total=len(rows), write=write
    )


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


def enqueue_settlement_paper_zip(items, user, *, connect_db, generate_statement, validate_permission):
    scopes = _settlement_scopes(items)
    frozen_packages = {}
    with connect_db() as conn:
        conn.execute("BEGIN")
        for (month, pi), document in frozen_statements(conn, scopes, "pi_merged_quantity_sheet").items():
            if isinstance(document, ValueError):
                raise document
            statement, lines = document
            validate_permission(user, statement)
            rows = statement_paper_attachment_rows(conn, statement, {"month": month, "pi": pi})
            frozen_packages[(month, pi)] = (statement, lines, rows)

    def write(output, progress):
        with open_paper_zip(output, grouped=True) as archive:
            for index, (month, pi) in enumerate(scopes, start=1):
                frozen = frozen_packages.get((month, pi))
                if frozen:
                    statement, lines, rows = frozen
                else:
                    scope = {"month": month, "pi": pi, "sourceType": "quantity_sheet", "persist": False}
                    with connect_db() as conn:
                        conn.execute("BEGIN")
                        statement, lines, _ = generate_statement(conn, scope, user)
                        validate_permission(user, statement)
                        rows = statement_paper_attachment_rows(conn, statement, scope)
                for row in rows:
                    archive.add_attachment(row, pi=pi)
                content = render_billing_statement_pdf(statement, lines)
                archive.add_summary(pi, billing_statement_filename(statement), content)
                progress(index)

    return pdf_export_cache.enqueue_zip(
        owner_id=user["id"], filename="饲养费结算资料 批量下载.zip", total=len(scopes), write=write
    )
