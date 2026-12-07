import sqlite3
import unittest
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import Mock, patch

from server_app.shared import clean_text
from server_app.web import pdf_exports, read_quantity_actions


class QuantityExportVersionsTests(unittest.TestCase):
    def test_pdf_requires_exact_source_versions_when_supplied(self):
        for body, status in (
            ({}, 202),
            ({"expectedVersions": {"sheet": "current"}}, 202),
            ({"expectedVersions": {"sheet": "old"}}, 409),
            ({"expectedVersions": {}}, 400),
            ({"expectedVersions": None}, 400),
        ):
            with self.subTest(body=body), closing(sqlite3.connect(":memory:")) as conn:
                sheet = {"id": "sheet", "updatedAt": "current"}
                actor = {"id": "admin"}
                handler = Mock()
                handler.require_user.return_value = actor
                handler.read_json_body.return_value = {"kind": "quantity_sheet", "ids": ["sheet"], **body}
                with (
                    patch.object(
                        pdf_exports, "_enqueue_quantity_pdf", return_value=SimpleNamespace(status="queued")
                    ) as enqueue,
                    patch.object(pdf_exports.pdf_export_cache, "job_payload", return_value={"status": "queued"}),
                ):
                    pdf_exports.start_pdf_export(
                        handler,
                        connect_db=lambda: conn,
                        get_quantity_sheet=Mock(return_value=sheet),
                        list_quantity_sheets_by_month_pi=Mock(),
                        validate_permission=Mock(),
                        generate_statement=Mock(),
                        clean_text=clean_text,
                    )
                self.assertEqual(handler.send_json.call_args.args[1], status)
                if status == 202:
                    enqueue.assert_called_once_with(sheet, actor["id"])
                else:
                    enqueue.assert_not_called()

    def test_paper_attachment_rejects_an_outdated_preview_before_opening_the_file(self):
        for version_query, expected in (
            ("", 200),
            ("?expectedUpdatedAt=current", 200),
            ("?expectedUpdatedAt=old", 409),
            ("?expectedUpdatedAt=", 409),
            ("?expectedUpdatedAt=current&expectedUpdatedAt=old", 409),
        ):
            with self.subTest(query=version_query), closing(sqlite3.connect(":memory:")) as conn:
                handler = Mock()
                path = "/api/quantity-sheets/sheet/paper-attachment"
                handler.path = path + version_query
                sheet = {"id": "sheet", "updatedAt": "current"}
                with (
                    patch.object(read_quantity_actions, "connect_db", return_value=conn),
                    patch.object(read_quantity_actions, "get_quantity_sheet", return_value=sheet),
                    patch.object(read_quantity_actions, "attachment_rows_for_sheets", return_value=[{"id": "paper"}]),
                    patch.object(read_quantity_actions, "open_paper_attachment") as open_paper,
                    patch.object(read_quantity_actions, "paper_metadata", return_value={"fileName": "paper.pdf"}),
                    patch.object(read_quantity_actions, "send_file_download") as download,
                ):
                    read_quantity_actions.ReadQuantityActionsMixin.get_quantity_sheet_paper_attachment(
                        handler, path, "sheet"
                    )
                if expected == 200:
                    download.assert_called_once()
                    handler.send_json.assert_not_called()
                else:
                    self.assertEqual(handler.send_json.call_args.args[1], expected)
                    open_paper.assert_not_called()
                    download.assert_not_called()
