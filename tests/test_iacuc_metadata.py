import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from server_app.cache import invalidate_data_cache
from server_app.domains.iacuc.metadata import read_index_status
from server_app.repositories.iacuc import read_iacuc_index
from server_app.web import iacuc


class IacucMetadataTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("CREATE TABLE experiment_applications(payload TEXT, imported_at TEXT)")
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.data = Path(self.directory.name) / "data.json"
        self.legacy = Path(self.directory.name) / "legacy.json"
        self.addCleanup(invalidate_data_cache, "iacuc_index", "iacuc_search_index")
        invalidate_data_cache("iacuc_index", "iacuc_search_index")

    def tearDown(self):
        self.conn.close()

    def search(self, query=""):
        handler = SimpleNamespace(path=f"/api/iacuc-index?{query}", current_user=lambda: {"id": "reader"})
        with (
            patch.object(iacuc, "connect_db", return_value=self.conn),
            patch.object(iacuc, "IACUC_INDEX_PATH", self.data),
            patch.object(iacuc, "LEGACY_IACUC_INDEX_PATH", self.legacy),
        ):
            return iacuc.iacuc_index_handler(handler, {}).payload

    def test_database_count_and_latest_timestamp_do_not_parse_payloads(self):
        self.conn.executemany(
            "INSERT INTO experiment_applications VALUES (?,?)",
            [("not-json", "2026-10-01"), ("also-not-json", "2026-10-02")],
        )
        with patch("server_app.repositories.iacuc.json.loads", side_effect=AssertionError("must not parse payload")):
            self.assertEqual(
                read_index_status(self.conn, self.data, self.legacy),
                {"count": 2, "updatedAt": "2026-10-02", "source": "database"},
            )

    def test_file_fallback_matches_legacy_reader_and_reuses_cache(self):
        self.legacy.write_text(json.dumps([{"iacuc": "Z1"}, {"iacuc": "Z2"}]), encoding="utf-8")
        expected = read_iacuc_index(self.conn, self.data, self.legacy)
        self.assertEqual(
            read_index_status(self.conn, self.data, self.legacy),
            {key: expected[key] for key in ("count", "updatedAt", "source")},
        )
        self.legacy.write_text("invalid-json", encoding="utf-8")
        self.assertEqual(read_index_status(self.conn, self.data, self.legacy)["count"], 2)
        self.assertEqual(read_index_status(self.conn, self.data, self.legacy)["source"], "legacy")

    def test_expiry_reuses_search_projection_without_losing_duplicates_dates_or_order(self):
        rows = [{"iacuc": "A", "projectEndDate": "2027-01-31"}, {"iacuc": "A"}, {"iacuc": ""}]
        self.conn.executemany(
            "INSERT INTO experiment_applications VALUES (?, 'now')", [(json.dumps(row),) for row in rows]
        )
        self.conn.commit()
        self.search()
        handler = SimpleNamespace(current_user=lambda: {"id": "reader"})
        with (
            patch.object(iacuc, "connect_db", return_value=self.conn),
            patch("server_app.repositories.iacuc._load_iacuc_index", side_effect=AssertionError("duplicate load")),
        ):
            self.assertEqual(
                iacuc.iacuc_expiry_handler(handler, {}).payload,
                {"items": [rows[0], {"iacuc": "A", "projectEndDate": None}], "count": 2},
            )

    def test_search_projection_stays_cacheable_when_full_index_is_too_large(self):
        notes = "synthetic" * 1500
        records = [
            ('{"iacuc":"wrong","iacuc":"Prefix2","project":"first","notes":' + json.dumps(notes) + "}").encode(
                "utf-16"
            ),
            json.dumps({"iacuc": "XPrefix1", "project": "substring", "notes": notes}),
            json.dumps({"iacuc": "prefix2", "project": "second", "notes": notes}),
            json.dumps({"project": "missing code"}),
            json.dumps({"iacuc": None, "project": "null code"}),
        ]
        self.conn.executemany(
            "INSERT INTO experiment_applications VALUES (?,?)",
            [(record, f"2026-10-0{i}") for i, record in enumerate(records, 1)],
        )
        self.conn.commit()
        selects = []
        self.conn.set_trace_callback(lambda sql: selects.append(sql) if sql.startswith("SELECT") else None)
        with patch("server_app.cache.CACHE_MAX_ITEM_BYTES", 4096):
            first = self.search("q=prefix&limit=2")
            self.assertEqual(self.search("q=prefix&limit=2"), first)
            self.assertEqual(len(selects), 1)
            self.assertEqual(first["count"], 3)
            self.assertEqual(first["source"], "database")
            self.assertEqual(first["updatedAt"], "2026-10-05")
            self.assertEqual(
                first["items"],
                [
                    {
                        "iacuc": code,
                        "project": project,
                        "pi": None,
                        "owner": None,
                        "funding": None,
                        "projectStartDate": None,
                        "projectEndDate": None,
                    }
                    for code, project in (("Prefix2", "first"), ("prefix2", "second"))
                ],
            )
            self.assertEqual([item["project"] for item in self.search("limit=2")["items"]], ["first", "substring"])
            self.assertEqual([item["project"] for item in self.search("q=NONE")["items"]], ["null code"])
            self.assertEqual(read_iacuc_index(self.conn, self.data, self.legacy)["items"][0]["notes"], notes)
            self.assertEqual(len(selects), 2)

    def test_search_preserves_file_fallback_precedence_and_full_records(self):
        self.legacy.write_text(json.dumps([{"iacuc": "Z1", "notes": "legacy"}]), encoding="utf-8")
        full = read_iacuc_index(self.conn, self.data, self.legacy)
        legacy = self.search("q=Z1&limit=1")
        self.assertEqual(legacy["source"], "legacy")
        self.assertEqual(legacy["updatedAt"], full["updatedAt"])
        self.assertNotIn("notes", legacy["items"][0])
        self.assertEqual(full["items"][0]["notes"], "legacy")

        self.data.write_text(json.dumps([{"iacuc": "Z2", "notes": "data"}]), encoding="utf-8")
        invalidate_data_cache("iacuc_index", "iacuc_search_index")
        current = self.search()
        self.assertEqual(current["source"], "data")
        self.assertEqual([item["iacuc"] for item in current["items"]], ["Z2"])
        self.assertEqual(read_iacuc_index(self.conn, self.data, self.legacy)["items"][0]["notes"], "data")
