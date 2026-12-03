import sqlite3
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query.comparison_calendar import prior_phase_window
from tests.assistant_acceptance_corpus import ADMIN, create_database


class PriorPhaseTests(unittest.TestCase):
    def test_single_day_and_elapsed_days_are_distinct_at_month_end(self):
        today = date(2024, 3, 31)
        (window,) = prior_phase_window("上个月到今天这个日号的合计", today)
        self.assertEqual((window.start, window.end), (date(2024, 2, 1), date(2024, 2, 29)))
        self.assertEqual(prior_phase_window("上月同一天的合计", today), ())
        self.assertIsNone(prior_phase_window("上月整月的合计", today))
        self.assertIsNone(prior_phase_window("那与上月同期比呢？", today))
        self.assertIsNone(prior_phase_window("上月同期与本月的技术服务费差多少？", today))
        self.assertEqual(prior_phase_window("上个月同一工作日的合计", today), ())

    def test_real_ask_returns_only_the_previous_window_and_carries_its_measure(self):
        with (
            TemporaryDirectory() as temp,
            patch.object(conversation, "business_today", return_value=date(2026, 12, 3)),
            patch.object(conversation, "_call_model", side_effect=AssertionError("local metric")),
        ):
            dbpath = Path(temp) / "data.sqlite"
            create_database(dbpath)
            with closing(sqlite3.connect(dbpath)) as db, db:
                sheet = db.execute("SELECT id FROM technical_service_sheets LIMIT 1").fetchone()[0]
                db.executemany(
                    "INSERT INTO technical_service_rows(sheet_id,date,quantity,amount_cents) VALUES (?,?,1,?)",
                    [
                        (sheet, "2026-11-01", 500),
                        (sheet, "2026-11-03", 300),
                        (sheet, "2026-11-24", 1100),
                        (sheet, "2026-11-26", 700),
                        (sheet, "2026-11-30", 9900),
                    ],
                )
            for question, amount, bounds in (
                ("上月同期技术服务费合计是多少？", 8, ("2026-11-01", "2026-11-03")),
                ("上月截至同期的技术服务费是多少？", 8, ("2026-11-01", "2026-11-03")),
                ("上个月到今天这个日号技术服务费多少钱？", 8, ("2026-11-01", "2026-11-03")),
                ("上个月技术服务费总共多少，只要算到跟今天同样的进度？", 8, ("2026-11-01", "2026-11-03")),
                ("上月同期的技术服务费多少？不要整月。", 8, ("2026-11-01", "2026-11-03")),
                ("上月同期当天技术服务费多少？", 3, ("2026-11-03", "2026-11-03")),
                ("上周同期进度技术服务费多少？", 18, ("2026-11-23", "2026-11-26")),
                ("上周同一天技术服务费多少？", 7, ("2026-11-26", "2026-11-26")),
            ):
                with self.subTest(question=question):
                    r = conversation.ask(ADMIN, {"question": question}, database_path=dbpath)
                    self.assertEqual(len(r["results"]), 1)
                    self.assertEqual(r["results"][0]["rows"][0]["service_fees"], amount)
                    (item,) = r["evidence"]["items"]
                    self.assertEqual(item["resultIndexes"], [0])
                    self.assertIn("技术服务", item["basis"])
                    self.assertTrue(all(b in item["period"] for b in bounds))
                    self.assertNotIn("参照期", r["answer"])
            received = conversation.ask(
                ADMIN, {"question": "上个月总共收了多少次，只要算到跟今天同样的进度？"}, database_path=dbpath
            )
            self.assertEqual(len(received["results"]), 1)
            self.assertEqual(received["evidence"]["items"][0]["period"], "2026-11-01 至 2026-11-03")
            previous = conversation.ask(ADMIN, {"question": "本月的技术服务费比上月多了吗？"}, database_path=dbpath)
            follow = conversation.ask(
                ADMIN, {"question": "那上月截至同期是多少？", "dialogue": previous["dialogue"]}, database_path=dbpath
            )
            self.assertEqual([r["rows"][0]["service_fees"] for r in follow["results"]], [8])
