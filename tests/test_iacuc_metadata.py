import json
import sqlite3
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from server_app.cache import invalidate_data_cache
from server_app.domains.iacuc.metadata import read_index_status
from server_app.performance import request_stages, request_timings
from server_app.repositories.application_context import applications_for_iacucs
from server_app.repositories.application_index import APPLICATION_DDL, APPLICATION_INDEX
from server_app.repositories.iacuc import (
    IACUC_INDEX_CACHE_KEYS,
    filter_iacuc_index,
    lookup_iacuc_principals,
    read_iacuc_expiry_index,
    read_iacuc_index,
    read_iacuc_principals,
    replace_experiment_applications,
)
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
        self.addCleanup(invalidate_data_cache, *IACUC_INDEX_CACHE_KEYS)
        invalidate_data_cache(*IACUC_INDEX_CACHE_KEYS)

    def tearDown(self):
        self.conn.close()

    def search(self, query=""):
        handler = SimpleNamespace(path=f"/api/iacuc-index?{query}", current_user=lambda: {"id": "reader"})
        with (
            # The caller owns this in-memory connection and any outer transaction.
            patch.object(iacuc, "connect_db", return_value=nullcontext(self.conn)),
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

    def test_single_exact_matches_use_project_index_keep_substring_count_and_global_timestamp(self):
        self.conn.execute(APPLICATION_DDL)
        self.conn.execute(APPLICATION_DDL)
        rows = [{"iacuc": k, "project": str(i)} for i, k in enumerate(["AZ1", "Z10", "z1", "Z1", "Z3"])]
        self.conn.executemany(
            "INSERT INTO experiment_applications VALUES (?,?)",
            [(json.dumps(row), str(i)) for i, row in enumerate(rows)],
        )
        self.conn.commit()
        traces = []
        self.conn.set_trace_callback(traces.append)
        with patch("server_app.repositories.iacuc._load_iacuc_index", side_effect=AssertionError("full load")):
            match = self.search("q=Z1&limit=1")
            self.assertEqual((match["count"], match["items"][0]["project"], match["updatedAt"]), (4, "2", "4"))
            self.assertEqual(self.search("q=ABSENT&limit=1")["items"], [])
            self.assertEqual(applications_for_iacucs(self.conn, ["Z1"]), {"Z1": rows[3]})
        self.conn.set_trace_callback(None)
        query = next(sql for sql in traces if "WITH summary AS" in sql)
        plan = [row[-1] for row in self.conn.execute("EXPLAIN QUERY PLAN " + query)]
        self.assertTrue(any("SEARCH" in step and APPLICATION_INDEX in step for step in plan), plan)
        self.assertEqual(self.search("q=Z&limit=1")["count"], 5)
        self.assertEqual(self.search("q=1&limit=1")["items"][0]["iacuc"], "AZ1")

    def test_ranked_page_matches_python_on_prefix_substring_empty_and_mixed_case_ties(self):
        self.conn.execute(APPLICATION_DDL)
        codes = ["AZ1", "z1_Z", "Z1-09", "Z1-X", "z1-x", "z10", "AZ1-X", "Z1", "z1", "Z10A", "Z1_A", "Z9"]
        rows = [{"iacuc": code, "project": str(i), "owner": ["A", i]} for i, code in enumerate(codes)]
        self.conn.executemany(
            "INSERT INTO experiment_applications VALUES (?,?)",
            [(json.dumps(row), f"{i:04d}") for i, row in enumerate(rows)],
        )
        self.conn.commit()
        full = read_iacuc_index(self.conn, self.data, self.legacy)
        with patch("server_app.repositories.iacuc._load_iacuc_index", side_effect=AssertionError("full load")):
            for q in ("z1", "1", "z1-", "_", "%", "1-x", "absent", ""):
                for size in (1, 3, 11, 80):
                    with self.subTest(q=q, size=size):
                        expected = filter_iacuc_index(full, q, size)
                        expected["items"] = [
                            {key: row.get(key) for key in iacuc.IACUC_INDEX_CLIENT_KEYS} for row in expected["items"]
                        ]
                        self.assertEqual(self.search(f"q={q}&limit={size}"), expected)

    def test_last_page_is_immutable_checked_for_limit_and_bypassed_inside_transactions(self):
        self.conn.execute(APPLICATION_DDL)
        self.conn.executemany(
            "INSERT INTO experiment_applications VALUES (?, 'same')",
            [(json.dumps({"iacuc": code, "owner": ["A"]}),) for code in ("Z1", "Z2", "Z3")],
        )
        self.conn.commit()
        page = self.search("q=z&limit=2")
        page["items"][0]["owner"].append("mutated")
        with (
            request_stages(),
            patch("server_app.repositories.iacuc.ranked_matches", side_effect=AssertionError("repeat SQL")),
        ):
            self.assertEqual(self.search("q=Z&limit=2")["items"][0]["owner"], ["A"])
            self.assertEqual(request_timings()["cacheHits"], 1)
            self.assertIn("iacuc_index.page", request_timings()["stageMs"])
        with request_stages():
            self.assertEqual(len(self.search("q=Z&limit=3")["items"]), 3)
            self.assertEqual(request_timings()["cacheHits"], 0)
        with request_stages():
            self.assertEqual(len(self.search("q=Z1&limit=3")["items"]), 1)
            self.assertEqual(request_timings()["cacheHits"], 0)
        self.assertEqual(len(self.search("q=Z&limit=3")["items"]), 3)
        self.conn.execute("DELETE FROM experiment_applications WHERE rowid=1")
        self.assertEqual(self.search("q=Z&limit=3")["count"], 2)
        self.conn.rollback()
        self.assertEqual(self.search("q=Z&limit=3")["count"], 3)

    def test_repeated_field_in_ranked_page_uses_the_final_imported_value(self):
        self.conn.execute(APPLICATION_DDL)
        self.conn.execute("""INSERT INTO experiment_applications VALUES ('{"iacuc":"Z1","pi":"A","pi":"B"}','now')""")
        self.conn.commit()
        self.assertEqual(self.search("q=z&limit=2")["items"][0]["pi"], "B")
        with request_stages():
            self.assertEqual(self.search("q=z&limit=2")["items"][0]["pi"], "B")
            self.assertIn("iacuc_index.filter", request_timings()["stageMs"])

    def test_principals_keep_exact_python_matches_order_caps_and_global_stamp_without_full_load(self):
        self.conn.execute("ALTER TABLE experiment_applications ADD COLUMN iacuc TEXT DEFAULT 'ignored'")
        self.conn.execute(APPLICATION_DDL)
        raw = [
            '{"iacuc":"z1","pi":"first"}',
            '{"iacuc":"Z1（历史）","pi":"annotated"}',
            '{"iacuc":"old","iacuc":"Z1","pi":"old","pi":"last"}',
            '{"iacuc":" Z1 ","pi":"spaced"}'.encode("utf-16"),
            '{"iacuc":"zß","pi":"unicode"}',
            '{"iacuc":null,"pi":"missing"}',
            '{"iacuc":23,"pi":"numeric"}',
            *[json.dumps({"iacuc": "Z1", "pi": n}) for n in range(85)],
            '{"iacuc":"AZ1","pi":"unrelated","notes":"skip large payload"}',
        ]
        self.conn.executemany(
            "INSERT INTO experiment_applications(payload,imported_at) VALUES (?,?)",
            [(record, f"{idx:04d}") for idx, record in enumerate(raw)],
        )
        self.conn.commit()
        codes = [" z1", "Z1", "ZSS", "none", "23"]
        expected = lookup_iacuc_principals(read_iacuc_index(self.conn, self.data, self.legacy), codes)
        self.assertEqual(expected["counts"], {"Z1": 88, "ZSS": 1, "NONE": 0, "23": 1})
        self.assertEqual(len(expected["items"]), 82)
        with patch("server_app.repositories.iacuc._load_iacuc_index", side_effect=AssertionError("full load")):
            self.assertEqual(read_iacuc_principals(self.conn, self.data, self.legacy, codes), expected)
            self.conn.execute("UPDATE experiment_applications SET imported_at='new' WHERE rowid=?", (len(raw),))
            self.assertEqual(
                read_iacuc_principals(self.conn, self.data, self.legacy, ["absent"]),
                {"counts": {"ABSENT": 0}, "items": [], "updatedAt": "new"},
            )
            self.conn.execute("DELETE FROM experiment_applications WHERE rowid=1")
            changed = read_iacuc_principals(self.conn, self.data, self.legacy, codes)
            self.assertEqual(changed["items"][0]["pi"], "last")
            self.conn.rollback()
            self.assertEqual(read_iacuc_principals(self.conn, self.data, self.legacy, codes), expected)

    def test_indexed_principals_use_legacy_file_only_for_empty_database(self):
        self.conn.execute(APPLICATION_DDL)
        self.legacy.write_text('[{"iacuc":"Z1","pi":"legacy"}]', encoding="utf-8")
        with self.assertRaises(ValueError):
            read_iacuc_principals(self.conn, self.data, self.legacy, ["Z1"] * 201)
        self.assertEqual(
            read_iacuc_principals(self.conn, self.data, self.legacy, ["z1"])["items"],
            [{"iacuc": "Z1", "pi": "legacy"}],
        )
        self.conn.execute("""INSERT INTO experiment_applications VALUES ('{"iacuc":"Z2"}','today')""")
        self.conn.commit()
        self.assertEqual(
            read_iacuc_principals(self.conn, self.data, self.legacy, ["Z1"]),
            {"counts": {"Z1": 0}, "items": [], "updatedAt": "today"},
        )

    def test_annotated_candidates_only_decode_full_payload_on_a_match(self):
        self.conn.execute(APPLICATION_DDL)
        rows = [
            {"iacuc": "other（旧号）", "notes": "skip" * 2000},
            {"iacuc": "Z2（旧号）", "notes": "first"},
            {"iacuc": "Z2", "notes": "later"},
        ]
        self.conn.executemany(
            "INSERT INTO experiment_applications VALUES (?, 'today')", [(json.dumps(row),) for row in rows]
        )
        with patch("server_app.repositories.application_index.json.loads", wraps=json.loads) as loads:
            self.assertEqual(applications_for_iacucs(self.conn, ["Z2"]), {"Z2": rows[1]})
        self.assertFalse(any("skip" in call.args[0] for call in loads.call_args_list))

    def test_indexed_legacy_fields_keep_python_matching_and_see_only_current_transaction(self):
        self.conn.execute(APPLICATION_DDL)
        original = {"iacuc": " Z2（旧号） ", "project": "legacy"}
        raw = [
            json.dumps(original),
            '{"iacuc":"x","iacuc":"Z1","owner":"old","owner":"new"}',
            json.dumps({"iacuc": "z1", "project": "later"}).encode("utf-16"),
            '{"iacuc":"Z2","project":"exact"}',
            '{"iacuc":null}',
            '{"project":"no code"}',
            '{"iacuc":"Z3","projectEndDate":"2028-05-01"}',
        ]
        self.conn.executemany("INSERT INTO experiment_applications VALUES (?, 'now')", [(v,) for v in raw])
        self.conn.commit()
        self.assertEqual(applications_for_iacucs(self.conn, ["Z2"])["Z2"], original)
        self.assertEqual(self.search("q=Z1&limit=1")["items"][0]["owner"], "new")
        self.assertEqual(self.search("q=none&limit=1")["count"], 1)
        self.assertEqual(self.search("q=z1&limit=1")["count"], 2)
        self.conn.execute(
            "UPDATE experiment_applications SET payload=? WHERE rowid=1", ('{"iacuc":"Z1","project":"inside"}',)
        )
        self.assertEqual(self.search("q=Z1&limit=1")["items"][0]["project"], "inside")
        self.assertEqual(applications_for_iacucs(self.conn, ["Z2"])["Z2"]["project"], "exact")
        self.assertTrue(self.conn.in_transaction)
        self.conn.rollback()
        self.assertEqual(self.search("q=Z1&limit=1")["items"][0]["owner"], "new")
        self.assertEqual(applications_for_iacucs(self.conn, ["Z2"])["Z2"], original)

    def test_expiry_cache_is_replaced_even_when_code_and_import_stamp_do_not_change(self):
        self.conn.execute("ALTER TABLE experiment_applications ADD COLUMN id TEXT")
        for key in ("iacuc", "raw_iacuc", "project", "pi", "owner", "funding"):
            self.conn.execute(f"ALTER TABLE experiment_applications ADD COLUMN {key} TEXT")
        self.conn.execute(APPLICATION_DDL)
        for date in ("2026-10-01", "2028-01-31"):
            source = {"iacuc": "Z1", "projectEndDate": date, "project": "does not belong in the expiry projection"}
            with self.conn:
                replace_experiment_applications(self.conn, [source], "same", lambda item, _: item)
            expiry = read_iacuc_expiry_index(self.conn, self.data, self.legacy)
            self.assertEqual(expiry["items"], [{"iacuc": "Z1", "projectEndDate": date}])
            self.assertEqual(self.search("q=Z1&limit=1")["items"][0]["project"], source["project"])
            self.assertEqual(self.search("q=Z1&limit=1")["items"][0]["projectEndDate"], date)

    def test_search_preserves_file_fallback_precedence_and_full_records(self):
        self.legacy.write_text(json.dumps([{"iacuc": "Z1", "notes": "legacy"}]), encoding="utf-8")
        full = read_iacuc_index(self.conn, self.data, self.legacy)
        legacy = self.search("q=Z1&limit=1")
        self.assertEqual(legacy["source"], "legacy")
        self.assertEqual(legacy["updatedAt"], full["updatedAt"])
        self.assertNotIn("notes", legacy["items"][0])
        self.assertEqual(full["items"][0]["notes"], "legacy")

        self.data.write_text(json.dumps([{"iacuc": "Z2", "notes": "data"}]), encoding="utf-8")
        invalidate_data_cache(*IACUC_INDEX_CACHE_KEYS)
        current = self.search()
        self.assertEqual(current["source"], "data")
        self.assertEqual([item["iacuc"] for item in current["items"]], ["Z2"])
        self.assertEqual(read_iacuc_index(self.conn, self.data, self.legacy)["items"][0]["notes"], "data")
