import sqlite3
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query.paging import PageExpired
from tests.assistant_acceptance_corpus import ADMIN, STAFF, create_database


class FeedbackModuleResolutionTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "site.sqlite"
        create_database(self.db)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("DELETE FROM feedback")
            for i, (module, status, day) in enumerate(
                [
                    ("海蓝账页", "closed", "2026-11-07"),
                    ("海蓝账页扩展", "closed", "2026-11-09"),
                    ("当班专用", "pending", "2026-11-08"),
                    ("十二月私有", "closed", "2026-12-01"),
                    ("已删除模块", "deleted", "2026-11-06"),
                ]
            ):
                conn.execute(
                    """INSERT INTO feedback (id,actor_id,request_id,request_hash,title,kind,module,description,
                                 author,environment,created_at,updated_at,status,repository)
                                 VALUES (?,?,?,'hash',?,'suggestion',?,'body','staff','{}',?,?,?,'')""",
                    (f"ticket-{i}", ADMIN["id"], f"request-{i}", f"标题-{i}", module, day, day, status),
                )
        self.enterContext(patch.object(conversation, "business_today", return_value=date(2026, 12, 3)))

    def ask(self, question, dialogue=None, actor=ADMIN):
        return conversation.ask(
            actor, {"question": question, **({"dialogue": dialogue} if dialogue else {})}, database_path=self.db
        )

    def test_clarification_and_exact_followup_retain_date_state_access_and_deleted_filter(self):
        with patch.object(conversation, "_call_model", side_effect=AssertionError("local query")):
            start = self.ask("上月已关闭的反馈有几条？")
            self.assertIn("2 条", start["answer"])
            choice = self.ask("那只看杂务专线模块的呢？", start["dialogue"])
            self.assertIn("clarification", choice)
            self.assertFalse(choice["results"])
            self.assertNotIn("0 条", choice["answer"])
            self.assertEqual({f["label"] for f in choice["followUps"]}, {"海蓝账页", "海蓝账页扩展"})
            for secret in ("当班专用", "十二月私有", "已删除模块", "标题-"):
                self.assertNotIn(secret, str(choice))
            confirmed = self.ask("模块名完全等于「海蓝账页」", choice["dialogue"])
            self.assertIn("1 条", confirmed["answer"])
            for raw in ("没登记的名称", "当班专用", "十二月私有"):
                self.assertIn("0 条", self.ask(f"模块名完全等于「{raw}」", choice["dialogue"])["answer"])
            with self.assertRaises(PageExpired):
                self.ask("模块名完全等于「海蓝账页」", choice["dialogue"], STAFF)

    def test_open_labels_can_match_stored_values_and_empty_scopes_can_return_zero(self):
        with patch.object(conversation, "_call_model", side_effect=AssertionError("local query")):
            actual = self.ask("上月海蓝账页模块的反馈有几条？")
            self.assertIn("1 条", actual["answer"])
            self.assertNotIn("clarification", actual)
            empty = self.ask("10月杂项入口模块的反馈有几条？")
            self.assertIn("0 条", empty["answer"])
            self.assertNotIn("followUps", empty)
            exact = self.ask("模块名完全等于「从未登记」的反馈有几条？")
            self.assertIn("0 条", exact["answer"])

    def test_planner_inferred_module_cannot_translate_an_unregistered_alias(self):
        plan = {
            "queries": [
                {
                    "dataset": "feedback",
                    "filters": [{"field": "module", "op": "eq", "value": "quarantine"}],
                    "metrics": [{"op": "count", "as": "n"}],
                }
            ]
        }
        with (
            patch.object(conversation, "_plan", return_value=plan) as planner,
            patch.object(conversation, "_review", side_effect=AssertionError("choices are local")),
        ):
            response = self.ask("能查到关于退票套件的反馈有多少条吗？")
        self.assertIn("clarification", response)
        self.assertFalse(response["results"])
        self.assertNotIn("海蓝账页", str(planner.call_args))
        self.assertNotIn("海蓝账页", response["dialogue"]["clarification"])

    def test_quote_protects_module_dates_but_keeps_explicit_creation_month(self):
        with patch.object(conversation, "_call_model", side_effect=AssertionError("exact local filter")):
            for month, expected in (("11月", "0 条"), ("12月", "1 条")):
                with self.subTest(month=month):
                    answer = self.ask(f"{month}模块名完全等于「十二月私有」的反馈有几条？")
                    self.assertIn(expected, answer["answer"])

    def test_explicit_module_code_uses_stored_literal_with_saved_month_and_status(self):
        code = "legacy-ledger.v7"
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE feedback SET module=? WHERE id IN ('ticket-0','ticket-2','ticket-3')", (code,))
        with patch.object(conversation, "_call_model", side_effect=AssertionError("explicit local module ID")):
            for field in ("模块标识为", "模块 ID 等于", "module code:", "模块编码="):
                with self.subTest(field=field):
                    reply = self.ask(f"只统计{field} {code} 的反馈有几条？")
                    self.assertIn("3 条", reply["answer"])
            prior = self.ask("上月已关闭的反馈有几条？")
            narrowed = self.ask(f"那只统计模块代码为 {code} 的呢？", prior["dialogue"])
            self.assertIn("1 条", narrowed["answer"])
            absent = self.ask("只统计模块 ID 等于 never-used-code 的反馈有几条？")
            self.assertIn("0 条", absent["answer"])
            self.assertNotIn("clarification", absent)
            uncertain = self.ask("只统计杂务专线模块的反馈有几条？")
            self.assertIn("clarification", uncertain)
