import io
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch

from openpyxl import load_workbook

from server_app.db import ObservedConnection
from server_app.web.monthly_summary import export_monthly_billing_summary


class MonthlySummaryPermissionTests(unittest.TestCase):
    def test_only_admin_or_lock_operator_can_reach_export_validation(self):
        for role, lock_allowed, expected_status in [
            ("admin", False, 400),
            ("admin", True, 400),
            ("room_admin", True, 400),
            ("room_admin", False, 403),
        ]:
            with self.subTest(role=role, lock_allowed=lock_allowed):
                handler = Mock()
                handler.require_user.return_value = {"role": role, "billingLockAllowed": lock_allowed}
                handler.read_json_body.return_value = {"month": "invalid"}
                connect = Mock()
                export_monthly_billing_summary(
                    handler,
                    connect_db=connect,
                    list_quantity_sheets_by_month=Mock(),
                    list_billing_workflows_by_month=Mock(),
                    read_rooms_for_quantity_sheets=Mock(),
                    read_principal_type_by_pi=Mock(),
                    read_applications_by_iacuc=Mock(),
                    audit_event=Mock(),
                    write_audit_events=Mock(),
                    now_iso=Mock(),
                    clean_text=lambda value: value,
                )
                self.assertEqual(handler.send_json.call_args.args[1], expected_status)
                connect.assert_not_called()
                if expected_status == 403:
                    handler.read_json_body.assert_not_called()

    def test_export_can_read_issued_version_without_current_sheets(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / "summary.sqlite"
        with sqlite3.connect(path, factory=ObservedConnection) as seed:
            seed.execute("CREATE TABLE export_audit (amount REAL)")
        handler = Mock()
        handler.require_user.return_value = {"role": "admin", "displayName": "管理员"}
        handler.read_json_body.return_value = {"month": "2026-06"}
        connections = []

        def connect():
            conn = sqlite3.connect(path, factory=ObservedConnection)
            connections.append(conn)
            return conn

        def read_snapshots(conn, keys, source_type):
            self.assertTrue(conn.in_transaction)
            self.assertEqual(keys, [("2026-06", "张教授")])
            self.assertEqual(source_type, "pi_merged_quantity_sheet")
            return {("2026-06", "张教授"): ({"iacucs": ["Z2026001"], "totalAmount": 0}, [])}

        def write_audit(conn, events):
            self.assertIsNot(conn, connections[0])
            with self.assertRaisesRegex(sqlite3.ProgrammingError, "closed database"):
                connections[0].execute("SELECT 1")
            self.assertFalse(conn.in_transaction)
            conn.execute("INSERT INTO export_audit VALUES (?)", (events[0]["reimbursementAmount"],))

        def send_file(_, body, filename, content_type):
            with closing(sqlite3.connect(path)) as reader:
                self.assertEqual(reader.execute("SELECT amount FROM export_audit").fetchone()[0], 12)
            worksheet = load_workbook(io.BytesIO(body)).active
            self.assertEqual(worksheet["D3"].value, "Z2026001")
            self.assertEqual(worksheet["M3"].value, 12)

        with (
            patch("server_app.web.monthly_summary.frozen_statements", side_effect=read_snapshots),
            patch("server_app.web.monthly_summary.export_sheets", return_value=[]),
            patch("server_app.web.monthly_summary.send_download", side_effect=send_file) as download,
        ):
            export_monthly_billing_summary(
                handler,
                connect_db=connect,
                list_quantity_sheets_by_month=lambda *_: [],
                list_billing_workflows_by_month=lambda *_: [
                    {"pi": "张教授", "reimbursementForms": [{"formNo": "报销-01", "amount": 12}]}
                ],
                read_rooms_for_quantity_sheets=lambda *_: [],
                read_principal_type_by_pi=lambda _: {},
                read_applications_by_iacuc=lambda _: {},
                audit_event=lambda *fields: fields[-1],
                write_audit_events=write_audit,
                now_iso=lambda: "2026-06-30",
                clean_text=lambda value: value,
            )
        download.assert_called_once()
        self.assertEqual(len(connections), 2)
        handler.send_json.assert_not_called()


if __name__ == "__main__":
    unittest.main()
