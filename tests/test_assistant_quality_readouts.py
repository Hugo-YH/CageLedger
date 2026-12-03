import sqlite3
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

from server_app.domains.assistant_query.quality_readouts import quality_answer
from server_app.domains.assistant_query.settings import save
from tests.assistant_acceptance_corpus import ADMIN, STAFF, create_database


class QualityReadoutsTests(unittest.TestCase):
    def setUp(self):
        root = self.enterContext(TemporaryDirectory())
        self.db = Path(root) / "sample.sqlite"
        create_database(self.db)
        self.conn = self.enterContext(closing(sqlite3.connect(self.db)))
        with self.conn:
            for table in ("data_quality_observations", "data_quality_issues", "data_quality_scans"):
                self.conn.execute(f"delete from {table}")
            for name, day, count in (
                ("a", "2026-10-01", 1),
                ("b", "2026-11-01", 1),
                ("c", "2026-11-03", 2),
                ("d", "2026-12-01", 0),
            ):
                self.conn.execute(
                    "insert into data_quality_scans values (?,?,?,?,?,?,?)", (name, "v", "sha", day, day, count, "{}")
                )
            for name, first, last, state in (
                ("one", "2026-10-01", "2026-11-03", "needs_review"),
                ("two", "2026-11-03", "2026-11-03", "retained_history"),
            ):
                self.conn.execute(
                    "insert into data_quality_issues values (?,?,?,?,?,?,?,?,?,?,?)",
                    (name, "r", "thing", name, "ref", "summary", state, "a", "c", first, last),
                )
            for scan, issue in (("a", "one"), ("b", "one"), ("c", "one"), ("c", "two")):
                self.conn.execute("insert into data_quality_observations values (?,?,?,?)", (scan, issue, "sha", "{}"))

    def ask(self, question, *, actor=ADMIN):
        return quality_answer(actor, question, date(2026, 12, 2), database_path=self.db)

    def test_ambiguous_counts_use_separate_sources(self):
        answer = self.ask("数据质量核查一共查出多少条问题？")
        self.assertIn("4 条发现", answer["answer"])
        self.assertIn("2 项", answer["answer"])
        self.assertEqual([r["dataset"] for r in answer["results"]], ["data_quality_scans", "data_quality_issues"])
        self.assertEqual([i["resultIndexes"] for i in answer["evidence"]["items"]], [[0], [1]])
        self.assertTrue(self.ask("数据质量问题有几项？", actor=STAFF)["results"])
        self.conn.row_factory = sqlite3.Row
        with self.conn:
            version = self.conn.execute("SELECT updated_at FROM assistant_settings WHERE id='default'").fetchone()
            save(
                self.conn,
                ADMIN,
                {
                    "enabled": True,
                    "allowedUserIds": [],
                    "allowAllData": False,
                    "accessMode": "all_users",
                    "expectedUpdatedAt": version[0] if version else None,
                },
            )
        self.assertFalse(self.ask("数据质量问题有几项？", actor=STAFF)["results"])

    def test_explicit_counts_and_latest_zero(self):
        for question, scalar, sources in [
            ("历次数据核查累计发现了多少条？", "4 条", ["data_quality_scans"]),
            ("数据核查扫描有几条不重复的发现？", "2 项", ["data_quality_issues"]),
            ("历次数据核查有多少条发现仍待处理？", "1 项", ["data_quality_issues"]),
            ("最近一次数据核查发现了多少问题？", "0 条", ["data_quality_scans"]),
            ("10月以前的数据核查结果按规则分组有多少项？", None, []),
        ]:
            with self.subTest(question=question):
                reply = self.ask(question)
                if scalar is None:
                    self.assertIsNone(reply)
                else:
                    self.assertIn(scalar, reply["answer"])
                    self.assertEqual([r["dataset"] for r in reply["results"]], sources)

    def test_period_deduplicates_observations_not_first_or_last_seen(self):
        result = self.ask("11月数据核查发现了多少问题？")
        self.assertIn("3 条", result["answer"])
        self.assertIn("2 项", result["answer"])
        first = self.ask("11月首次发现的数据质量问题有几项？")
        self.assertIn("1 项", first["answer"])
        with self.conn:
            self.conn.execute("delete from data_quality_observations where scan_id='b'")
        partial = self.ask("11月数据核查发现了多少问题？")
        self.assertIn("条发现", partial["answer"])
        self.assertIn("总数待核实", partial["answer"])
        self.assertEqual(partial["evidence"]["completeness"], "partial")
        empty = self.ask("9月数据核查发现了多少问题？")
        self.assertIn("没有已归档扫描", empty["answer"])
        zero = self.ask("12月数据核查发现了多少问题？")
        self.assertIn("0 条发现", zero["answer"])
        self.assertIn("0 项", zero["answer"])
