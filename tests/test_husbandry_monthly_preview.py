"""Read-only monthly projections are reusable only for exactly the same source rows."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch

from server_app.cache import invalidate_data_cache_prefixes
from server_app.domains.husbandry import monthly_cages as monthly
from server_app.domains.quantity.application import quantity_sheet_db_values
from server_app.performance import request_stages, request_timings
from server_app.repositories.quantity_sheets import update_quantity_sheet
from server_app.shared.concurrency import StaleWriteError
from tests.test_husbandry_monthly_cages import MONTH, MonthlyCagesFixture


class MonthlyPreviewTests(MonthlyCagesFixture):
    def setUp(self):
        super().setUp()
        invalidate_data_cache_prefixes("husbandry_page::monthly:")
        self.addCleanup(invalidate_data_cache_prefixes, "husbandry_page::monthly:")
        self.body = {"period": MONTH, "roomIds": ["a"]}
        self.source = self.sheet("source", "b", iacuc="Z2024012", animalDetailEnabled=True)
        self.sheet(
            "dest",
            animalDetailEnabled=True,
            initialAnimalCount=5,
            initialCageCount=2,
            rows=[dict(date=MONTH + "-01", transferSourceSheetId="source", addedCount=2)],
        )

    def prepare(self, *, export=False, room_only=False, **overrides):
        reader = sqlite3.connect(":memory:")
        try:
            reader.row_factory = sqlite3.Row
            self.conn.backup(reader)
            reader.execute("PRAGMA query_only=ON")
            reader.execute("BEGIN")
            return monthly.prepare_snapshot(reader, {**self.body, **overrides}, export=export, room_only=room_only)
        finally:
            reader.close()

    def test_preview_times_reads_even_when_the_aggregation_is_reused(self):
        for aggregate in (True, False):
            with self.subTest(aggregate=aggregate), request_stages():
                self.prepare()()
                stages = request_timings()["stageMs"]
                self.assertIn("husbandry.sheets", stages)
                self.assertEqual("husbandry.aggregate" in stages, aggregate)

    def test_simultaneous_readers_coalesce_and_never_share_mutable_responses(self):
        expected = self.query(roomIds=["a"])
        barrier = Barrier(4)

        def read(job):
            barrier.wait(timeout=5)
            return job()

        with patch.object(monthly, "_aggregate", wraps=monthly._aggregate) as aggregate:
            jobs = [self.prepare() for _ in range(barrier.parties)]
            with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
                reports = list(pool.map(read, jobs))
            self.assertEqual(reports, [expected] * len(jobs))
            reports[0]["principals"].clear()
            self.assertEqual(reports[1], expected)
            self.assertEqual(self.prepare(roomIds=["a", "a"])(), expected)
            aggregate.assert_called_once()

    def test_version_covers_joined_room_and_unselected_transfer_source_and_cutoff(self):
        saved = self.prepare()()
        self.assertEqual(saved["added"][0], 2)
        old = self.prepare()
        self.source["animalDetailEnabled"] = False
        with self.conn:
            update_quantity_sheet(self.conn, self.source, quantity_sheet_db_values(self.source))
        changed = self.prepare()()
        self.assertNotEqual(changed["version"], saved["version"])
        self.assertIsNone(changed["added"][0])
        self.assertEqual(old(), saved)
        with self.assertRaises(StaleWriteError):
            self.prepare(export=True, version=saved["version"], layout="roomMonthly")()
        with self.conn:
            self.conn.execute("UPDATE rooms SET name='改名' WHERE id='a'")
        moved = self.prepare()()
        self.assertEqual({r["id"]: r["name"] for r in moved["options"]["rooms"]}, {"a": "改名", "b": "一室"})
        self.assertNotEqual(moved["version"], changed["version"])
        self.assertEqual(self.prepare(roomIds=["b"])()["sheetCount"], 1)
        self.today = "2024-03-05"
        self.assertEqual(len(self.prepare()()["days"]), 5)

    def test_export_and_write_transactions_always_compute_and_reject_stale_inputs(self):
        saved = self.prepare()()
        with patch.object(monthly.page_cache, "monthly_preview", side_effect=AssertionError("unexpected cache")):
            self.assertEqual(self.prepare(export=True, version=saved["version"])()["version"], saved["version"])
            with self.conn:
                self.conn.execute("UPDATE rooms SET name='改名' WHERE id='a'")
                current = monthly.snapshot(self.conn, self.body)
                self.assertNotEqual(current["version"], saved["version"])
        self.assertEqual(current, self.prepare()())

    def test_room_download_keeps_full_export_data_without_building_chart_rankings(self):
        body = dict(export=True, version=self.prepare()()["version"], layout="roomMonthly")
        full = self.prepare(**body)()
        with patch.object(monthly, "_protocol", side_effect=AssertionError("unexpected chart ranking")):
            download = self.prepare(**body, room_only=True)()
        self.assertTrue(download["roomReports"])
        self.assertEqual(download, {key: full[key] for key in download})
        self.assertNotIn("principals", download)
        with self.assertRaises(StaleWriteError):
            self.prepare(**{**body, "version": "stale"}, room_only=True)()

    def test_source_order_preserves_sql_order_without_sorting_payloads_in_sqlite(self):
        for i, room in enumerate((None, "", "a", "a", "一室", "二室", b"legacy")):
            key = f"row-{7 - i}"
            self.sheet(key)
            with self.conn:
                self.conn.execute("UPDATE quantity_sheets SET room_id=? WHERE id=?", (room, key))
        expected = [
            r[0]
            for r in self.conn.execute("SELECT id FROM quantity_sheets WHERE month=? ORDER BY room_id,id", (MONTH,))
        ]
        statements = []
        self.conn.set_trace_callback(statements.append)
        try:
            rows = monthly.repository.monthly_quantity_sheets(self.conn, MONTH)
        finally:
            self.conn.set_trace_callback(None)
        self.assertEqual([row["id"] for row in rows], expected)
        self.assertEqual(len(statements), 1)
        plan = [r[-1] for r in self.conn.execute("EXPLAIN QUERY PLAN " + statements[0])]
        self.assertFalse(any("TEMP B-TREE" in step for step in plan), plan)
