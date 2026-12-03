import sqlite3
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from server_app.domains.assistant_query import conversation
from tests.assistant_acceptance_corpus import ADMIN, create_database


class MonthPhaseGuardTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "data.sqlite"
        create_database(self.db)
        self.enterContext(patch.object(conversation, "business_today", return_value=date(2026, 12, 3)))
        with closing(sqlite3.connect(self.db)) as db, db:
            sheet = db.execute("SELECT id FROM technical_service_sheets LIMIT 1").fetchone()[0]
            db.executemany(
                "INSERT INTO technical_service_rows (sheet_id, date, quantity, amount_cents) VALUES (?,?,1,?)",
                [
                    (sheet, f"2026-{month}-{day}", n)
                    for month, day, n in (
                        ("10", "02", 100),
                        ("11", "02", 400),
                        ("12", "01", 700),
                        ("10", "20", 3000),
                        ("11", "20", 9000),
                    )
                ],
            )

    def ask(self, text):
        return conversation.ask(ADMIN, {"question": text}, database_path=self.db)

    def test_day_progress_and_explicit_whole_months_take_distinct_windows(self):
        with patch.object(
            conversation,
            "_plan",
            side_effect=AssertionError("fully grounded comparison"),
        ):
            for q in (
                "十一月和十月的技术服务费，照今天的进度比一比，差多少？",
                "比较十一月和十月各自前3天的技术服务费差额。",
                "本月和上月技术服务费别比整月，看看差额。",
            ):
                with self.subTest(q=q):
                    self.assertIn("增加 3 元", self.ask(q)["answer"].split("。")[0])
            for q in (
                "十一月和十月的技术服务费，差多少？",
                "十一月和十月的技术服务费，就比整月，差多少？",
            ):
                self.assertIn("增加 63 元", self.ask(q)["answer"].split("。")[0])
            self.assertIn(
                "clarification",
                self.ask("两个历史月份，十一月和十月技术服务费只比相同进度，别算整月。"),
            )

    def test_generic_fallback_cannot_substitute_month_totals(self):
        # This additional literal predicate sends the question through model planning.
        q = "十一月和十月技术服务费各自前3天差多少？只统计金额大于零的。"

        def proposal(ends):
            return {
                "queries": [
                    {
                        "dataset": "technical_service_rows",
                        "metrics": [{"op": "sum", "field": "amount", "as": "total"}],
                        "filters": [
                            {"field": "amount", "op": "gt", "value": 0},
                            {
                                "field": "date",
                                "op": "during",
                                "value": [f"2026-{month}-01", f"2026-{month}-{end}"],
                            },
                        ],
                    }
                    for month, end in zip(("11", "10"), ends, strict=True)
                ]
            }

        with patch.object(conversation, "_review", return_value={"status": "ok"}):
            with patch.object(conversation, "_plan", return_value=proposal(("30", "31"))) as planner:
                self.assertFalse(self.ask(q)["results"])
                self.assertTrue(planner.called)
            with patch.object(conversation, "_plan", return_value=proposal(("03", "03"))):
                results = self.ask(q)["results"]
                self.assertEqual([r["rows"][0]["total"] for r in results], [4, 1])
