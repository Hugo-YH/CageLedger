import sqlite3
import unittest
from contextlib import closing
from unittest.mock import MagicMock, Mock
from urllib.error import HTTPError

from scripts.restore_drill.http_checks import require_anonymous_denial
from scripts.restore_drill.references import references


class RestoreDrillQuantityTests(unittest.TestCase):
    def test_pre_attachment_database_and_encoded_compatibility_route(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.row_factory = sqlite3.Row
            self.assertEqual(references(conn), {"local": [], "remote": []})

            conn.execute("CREATE TABLE quantity_sheet_paper_attachments(sheet_id TEXT, stored_name TEXT)")
            name = "ab" * 16 + ".pdf"
            conn.execute("INSERT INTO quantity_sheet_paper_attachments VALUES (?, ?)", ("表 #1", name))
            (item,) = references(conn)["local"]
            self.assertEqual(item["path"], f"quantity-sheets/{name}")
            self.assertEqual(item["endpoint"], "/api/quantity-sheets/%E8%A1%A8%20%231/paper-attachment")

    def test_unsafe_and_noncanonical_names_are_rejected(self):
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.row_factory = sqlite3.Row
            conn.execute("CREATE TABLE quantity_sheet_paper_attachments(sheet_id TEXT, stored_name TEXT)")
            conn.execute("INSERT INTO quantity_sheet_paper_attachments VALUES ('drill', '')")
            for name in ("../outside.pdf", "A" * 32 + ".pdf", b"a" * 32 + b".pdf"):
                with self.subTest(name=name), self.assertRaisesRegex(ValueError, "纸质附件存储名称无效"):
                    conn.execute("UPDATE quantity_sheet_paper_attachments SET stored_name=?", (name,))
                    references(conn)

    def test_anonymous_download_is_a_failure_if_allowed_or_wrong_status(self):
        url = "http://127.0.0.1/api/quantity-sheets/drill/paper-attachment"
        response = MagicMock()
        response.__enter__.return_value.status = 200
        opener = Mock()
        opener.open.return_value = response
        with self.assertRaisesRegex(ValueError, "HTTP 200"):
            require_anonymous_denial(opener, url)
        opener.open.side_effect = HTTPError(url, 403, "Forbidden", {}, None)
        with self.assertRaisesRegex(ValueError, "HTTP 403"):
            require_anonymous_denial(opener, url)
