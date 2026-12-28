"""Domain-specific GET adapters; connection and permission boundaries unchanged."""

import re
import tempfile
from contextlib import ExitStack
from http import HTTPStatus
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from server_app.db import connect_db
from server_app.domains.billing.document_revision import settlement_document_revision
from server_app.domains.billing.frozen import frozen_statement
from server_app.domains.billing.generation import validate_quantity_sheet_permission
from server_app.domains.husbandry.ledger import single_housing_room
from server_app.domains.husbandry.monthly_cages import inferred_cages
from server_app.domains.quantity.application import read_room_payload
from server_app.domains.quantity.facade import (
    get_quantity_sheet,
    list_quantity_sheet_filter_options,
    list_quantity_sheets_page,
    quantity_sheet_presentation,
)
from server_app.domains.quantity.opening_balance import previous_month_opening_balance
from server_app.domains.quantity.paper_attachments import (
    PaperAttachmentUnavailable,
    open_paper_attachment,
    paper_metadata,
    paper_zip_filename,
    pin_paper_zip_attachments,
    statement_paper_attachment_rows,
    write_paper_zip,
)
from server_app.http import send_file_download
from server_app.repositories.billing import find_latest_quantity_sheet_pi as find_latest_quantity_sheet_pi_repository
from server_app.repositories.payload import read_payloads
from server_app.repositories.quantity_paper_attachments import attachment_rows_for_scopes, attachment_rows_for_sheets
from server_app.runtime_logging import log_stage
from server_app.shared import clean_text
from server_app.shared.concurrency import StaleWriteError, require_exact_version
from server_app.web.pdf_exports import download_quantity_sheet_pdf
from server_app.web.ports import app_ports
from server_app.web.server import list_database


class ReadQuantityActionsMixin:
    def get_quantity_sheets(self, path):
        if not self.require_user():
            return
        query = parse_qs(urlparse(self.path).query)
        view = clean_text(query.get("view", [""])[0])
        if view not in ("", "summary", "ids"):
            self.send_json({"error": "列表视图无效"}, HTTPStatus.BAD_REQUEST)
            return
        with list_database(self, connect_db) as conn:
            with log_stage("quantity_list", "page", component="quantity", slow_only=True):
                result = list_quantity_sheets_page(conn, self.list_filters(), ids_only=view == "ids")
            if view != "ids":
                with log_stage("quantity_list", "presentation", component="quantity", slow_only=True):
                    result = {**result, "items": quantity_sheet_presentation(conn, result["items"])}
        self.send_json(result)
        return

    def get_quantity_sheets_filter_options(self, path):
        if not self.require_user():
            return
        query = parse_qs(urlparse(self.path).query)
        column = clean_text(query.get("column", [""])[0])
        with connect_db() as conn:
            self.send_json(list_quantity_sheet_filter_options(conn, self.list_filters(), column))
        return

    def get_quantity_sheets_pi_history(self, path):
        user = self.require_user()
        if not user:
            return
        query = parse_qs(urlparse(self.path).query)
        iacuc = clean_text(query.get("iacuc", [""])[0]).upper()
        before_month = clean_text(query.get("beforeMonth", [""])[0])
        if not iacuc or not before_month:
            self.send_json({"error": "缺少 iacuc 或 beforeMonth 参数"}, HTTPStatus.BAD_REQUEST)
            return
        with connect_db() as conn:
            self.send_json({"item": find_latest_quantity_sheet_pi_repository(conn, iacuc, before_month)})
        return

    def get_quantity_sheet_opening_balance(self, path):
        if not self.require_user():
            return
        query = parse_qs(urlparse(self.path).query)
        month, iacuc, room_id = (clean_text(query.get(key, [""])[0]) for key in ("month", "iacuc", "roomId"))
        try:
            with connect_db() as conn:
                conn.execute("BEGIN")
                balance = previous_month_opening_balance(conn, month, iacuc, room_id)
        except ValueError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return
        self.send_json({"item": balance})

    def get_quantity_sheet_rooms(self, path):
        if not self.require_user():
            return
        with connect_db() as conn:
            rooms = read_payloads(conn, "rooms", "rowid")
        self.send_json({"items": [{**room, "singleHousing": single_housing_room(room)} for room in rooms]})
        return

    def get_quantity_sheet_pdf(self, path, sheet_id):
        download_quantity_sheet_pdf(
            self,
            sheet_id,
            connect_db=connect_db,
            get_quantity_sheet=get_quantity_sheet,
            validate_permission=validate_quantity_sheet_permission,
        )
        return

    def get_quantity_sheet_paper_attachment(self, path, sheet_id):
        user = self.require_user()
        if not user:
            return
        versions = parse_qs(urlparse(self.path).query, keep_blank_values=True).get("expectedUpdatedAt")
        try:
            with connect_db() as conn:
                conn.execute("BEGIN")
                sheet = get_quantity_sheet(conn, sheet_id)
                validate_quantity_sheet_permission(user, sheet)
                if versions is not None:
                    require_exact_version(
                        sheet.get("updatedAt"),
                        versions[0] if len(versions) == 1 else None,
                        "数量统计表已更新，请重新读取预览后下载附件。",
                    )
                rows = attachment_rows_for_sheets(conn, [sheet_id])
            if not rows:
                raise LookupError("这张数量统计表尚未上传纸质附件")
            with open_paper_attachment(rows[0]) as paper:
                send_file_download(self, paper, paper_metadata(rows[0])["fileName"], "application/pdf")
        except LookupError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
        except PermissionError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
        except StaleWriteError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.CONFLICT)
        except PaperAttachmentUnavailable as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.SERVICE_UNAVAILABLE)

    def get_settlement_quantity_paper_zip(self, path):
        user = self.require_user()
        if not user:
            return
        query = parse_qs(urlparse(self.path).query, keep_blank_values=True)
        month = clean_text(query.get("month", [""])[0])
        pi = clean_text(query.get("pi", [""])[0])
        scope = query.get("scope", [""])[0]
        versions = query.get("documentVersion")
        if not pi or not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
            self.send_json({"error": "请提供有效的统计月份和项目负责人"}, HTTPStatus.BAD_REQUEST)
            return
        if scope not in ("", "statement") or (versions is not None and scope != "statement"):
            self.send_json({"error": "附件读取范围无效"}, HTTPStatus.BAD_REQUEST)
            return
        try:
            with ExitStack() as files:
                with connect_db() as conn:
                    conn.execute("BEGIN")
                    target = {"month": month, "pi": pi, "sourceType": "quantity_sheet", "persist": False}
                    document = (
                        frozen_statement(conn, month, pi, "pi_merged_quantity_sheet") if scope == "statement" else None
                    )
                    if versions is not None and document is None:
                        document = app_ports().generate_billing_statement_by_pi(conn, target, user)[:2]
                    if document is not None:
                        validate_quantity_sheet_permission(user, document[0])
                        if versions is not None:
                            require_exact_version(
                                settlement_document_revision(*document),
                                versions[0] if len(versions) == 1 else None,
                                "结算单已更新，请重新打开预览后下载",
                            )
                        rows = statement_paper_attachment_rows(conn, document[0], target)
                    else:
                        rows = attachment_rows_for_scopes(conn, [(month, pi)])
                    if not rows:
                        raise LookupError("所选结算范围没有纸质附件")
                    staging = pin_paper_zip_attachments(rows)
                    directory = Path(files.enter_context(staging)) if staging is not None else None
                archive = files.enter_context(tempfile.TemporaryFile())
                write_paper_zip(rows, archive, attachment_directory=directory)
                send_file_download(self, archive, paper_zip_filename(month, pi), "application/zip")
        except LookupError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
        except PermissionError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
        except StaleWriteError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.CONFLICT)
        except ValueError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
        except PaperAttachmentUnavailable as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.SERVICE_UNAVAILABLE)

    def get_quantity_sheet(self, path, sheet_id):
        user = self.require_user()
        if not user:
            return
        try:
            with connect_db() as conn:
                conn.execute("BEGIN")
                sheet = get_quantity_sheet(conn, sheet_id)
                validate_quantity_sheet_permission(user, sheet)
                result = {"item": quantity_sheet_presentation(conn, [sheet])[0]}
                room = read_room_payload(conn, sheet.get("roomId")) or {}
                if counts := inferred_cages(sheet, room):
                    result["inferredCages"] = counts
                self.send_json(result)
        except LookupError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
        except PermissionError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
        return
