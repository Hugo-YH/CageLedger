import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query.answer_shape import PlanMismatch, normalize_answer_queries
from server_app.domains.assistant_query.query import query_page, run_queries
from server_app.domains.assistant_query.query_continuity import remember_scope
from server_app.domains.assistant_query.query_evidence import prepare_queries, query_outcome
from server_app.domains.assistant_query.verified_readouts import plan_readout, render_readout, spoken_question
from tests.assistant_acceptance_corpus import ADMIN, create_database

TODAY = date(2026, 12, 3)


class VerifiedReadoutTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "assistant.sqlite"
        create_database(self.db)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.executemany(
                """INSERT INTO animal_inspection_findings
                    (id,inspection_id, room_id,module_code,node_code,severity,status,recheck_due_at,updated_at,payload)
                    VALUES (?,'inspection','room-A','m',?,1,'pending_recheck',?,'2026-12-02','{}')""",
                [
                    (key, key, when)
                    for key, when in (
                        ("late-old", "2026-11-19"),
                        ("late-new", "2026-12-02"),
                        ("next-a", "2026-12-04"),
                        ("next-b", "2026-12-04"),
                        ("no-date", ""),
                    )
                ],
            )
            for n in range(30):
                conn.execute("INSERT INTO rooms(id,name,payload) VALUES (?,?, '{}')", (f"extra{n}", f"备选房{n}"))

    def evaluate(self, question, requests, expectation=None, inherited=False):
        queries, goal, readout = plan_readout(question, requests, expectation, TODAY, inherited=inherited)
        scoped = normalize_answer_queries(question, queries, expectation=goal, today=TODAY)
        prepared = prepare_queries(question, scoped)
        results = run_queries(ADMIN, prepared, database_path=self.db)
        answer, evidence, meta = query_outcome(
            prepared, results, question=question, expectation=goal, output_requests=scoped, today=TODAY
        )
        answer, evidence = render_readout(readout, results, answer, evidence)
        return results, answer, evidence, meta

    def test_conversation_counts_full_filtered_set_and_pages_the_roster(self):
        plan = {
            "queries": [
                {
                    "dataset": "rooms",
                    "select": ["name"],
                    "limit": 3,
                    "filters": [{"field": "name", "op": "contains", "value": "备选房"}],
                }
            ]
        }
        with (
            patch.object(conversation, "_plan", return_value=plan),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            response = conversation.ask(ADMIN, {"question": "名字含备选房的有几间？都有哪些？"}, database_path=self.db)
        total, roster = response["results"]
        self.assertEqual(total["rows"][0]["records"], 30)
        self.assertIn("30 条", response["answer"])
        self.assertEqual(len(roster["rows"]), 3)
        page_two = query_page(ADMIN, {"token": roster["page"]["token"], "offset": 3}, database_path=self.db)
        self.assertNotEqual(page_two["rows"], roster["rows"])
        self.assertEqual(response["evidence"]["items"][1]["resultIndexes"], [1])

    def test_urgency_uses_complete_scope_ties_and_missing_dates(self):
        q = "待复查的巡检异常有几个？最急的是哪几个？"
        conditions = [
            {"field": "status", "op": "eq", "value": "pending_recheck"},
            {"field": "roomId", "op": "eq", "value": "room-A"},
        ]
        result, answer, evidence, meta = self.evaluate(q, [{"dataset": "inspection_findings", "filters": conditions}])
        for part in ("共 6 条", "逾期 2 条", "2026-11-19", "late-old", "2026-12-04", "next-a", "next-b", "1 条未登记"):
            self.assertIn(part, answer)
        self.assertEqual(len(result), 4)
        self.assertEqual(evidence["completeness"], "partial")
        self.assertNotIn("late-new", answer)
        self.assertNotIn("next-a", str(meta))

    def test_today_is_upcoming_and_previous_date_scope_is_preserved(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE animal_inspection_findings SET recheck_due_at='2026-12-03' WHERE id='next-a'")
        q = "接下来最早复查的是哪几个？"
        conditions = [{"field": "status", "op": "eq", "value": "pending_recheck"}]
        _, answer, _, _ = self.evaluate(q, [{"dataset": "inspection_findings", "filters": conditions}])
        self.assertIn("2026-12-03", answer)
        self.assertNotIn("late-new", answer)
        conditions.append({"field": "recheckDueDate", "op": "gte", "value": "2026-12-08"})
        _, answer, _, _ = self.evaluate(q, [{"dataset": "inspection_findings", "filters": conditions}], inherited=True)
        self.assertIn("2026-12-08", answer)
        self.assertNotIn("next-a", answer)

    def test_scalar_field_date_and_count_are_validated_beyond_planner_aliases(self):
        q = "巡检等复查的最早期限是哪天？"
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("local verified deadline")),
        ):
            answer = conversation.ask(ADMIN, {"question": q}, database_path=self.db)
        self.assertIn("2026-11-19", answer["answer"])
        self.assertIn("1 条未登记", answer["answer"])
        with self.assertRaises(PlanMismatch):
            plan_readout("巡检异常最早复查日期是哪天？", [{"dataset": "system_users"}], None, TODAY)
        _, answer, _, _ = self.evaluate("有几个人？", [{"dataset": "researchers", "select": ["name"]}])
        self.assertIn("2 条", answer)
        sample = [{"dataset": "data_quality_scans", "metrics": [{"op": "sum", "field": "findingCount", "as": "total"}]}]
        self.assertEqual(plan_readout("这些扫描有几条发现？", sample, None, TODAY), (sample, None, None))
        sample = [{"dataset": "researchers", "select": ["department"]}]
        self.assertEqual(plan_readout("有几个部门？", sample, None, TODAY), (sample, None, None))

    def test_open_deadline_excludes_blank_legacy_dates_from_overdue_count(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE placement_tasks SET planned_move_in_date='' WHERE status='pending'")
        candidate = {
            "dataset": "placement_tasks",
            "filters": [{"field": "status", "op": "in", "value": ["pending", "reserved"]}],
        }
        _, answer, _, _ = self.evaluate("待进驻的任务已经逾期几项？", [candidate])
        self.assertIn("逾期 0 条", answer)
        self.assertIn("2 条未登记计划入房日", answer)

    def test_only_business_spellings_change(self):
        self.assertEqual(spoken_question("8103 饲仰间的复察期限是几号？"), "8103 饲养间的复查期限是几号？")
        for q in (
            "单号 A-饲仰间-03",
            "叫做技木服务费的项目",
            "查「复察期限」的登记数",
            "金额 123.45 元，日期 2026-12-03",
        ):
            self.assertEqual(spoken_question(q), q)

    def test_elliptical_questions_use_only_authorized_prior_predicates(self):
        conditions = [
            {"field": "status", "op": "eq", "value": "pending_recheck"},
            {"field": "roomId", "op": "eq", "value": "room-A"},
        ]
        original = {"dataset": "inspection_findings", "filters": conditions, "metrics": [{"op": "count", "as": "n"}]}
        dialogue = {
            "question": "看看待复查的条数",
            "queryToken": remember_scope(ADMIN, [original], database_path=self.db),
        }
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("scope already established")),
        ):
            for q, expected in (
                ("那哪几个？", "late-old"),
                ("那总共几项？", "6 条"),
                ("那最早要处理的是哪几个？", "最早逾期为 2026-11-19"),
                ("那接下来最早到期的是哪几个？", "同日共 2 条"),
            ):
                with self.subTest(q=q):
                    response = conversation.ask(ADMIN, {"question": q, "dialogue": dialogue}, database_path=self.db)
                    self.assertIn(expected, response["answer"])
                    self.assertNotIn("resolved", str(response["results"]))

    def test_ranked_follow_up_keeps_ties_and_grouped_or_ambiguous_antecedents_ask(self):
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("no external planner")),
        ):
            first = conversation.ask(
                ADMIN, {"question": "待复查的巡检异常接下来最早到期是哪天？"}, database_path=self.db
            )
            again = conversation.ask(
                ADMIN, {"question": "那哪几个？", "dialogue": first["dialogue"]}, database_path=self.db
            )
            self.assertEqual([r["id"] for r in again["results"][0]["rows"]], ["next-a", "next-b"])
            requests = [
                {"dataset": "rooms", "groupBy": ["name"], "metrics": [{"op": "count", "as": "n"}]},
                {"dataset": "rooms", "select": ["id"], "limit": 1, "orderBy": [{"field": "id", "direction": "asc"}]},
            ]
            for scope in requests:
                token = remember_scope(ADMIN, [scope], database_path=self.db)
                again = conversation.ask(
                    ADMIN,
                    {"question": "那总共几个？", "dialogue": {"question": "统计", "queryToken": token}},
                    database_path=self.db,
                )
                self.assertIn("clarification", again)
                self.assertEqual(again["results"], [])

    def test_tied_full_count_is_independent_of_page_size_and_unknown_deadlines_have_names(self):
        previous = {
            "dataset": "inspection_findings",
            "select": ["id"],
            "limit": 1,
            "filters": [{"field": "status", "op": "eq", "value": "pending_recheck"}],
        }
        results, answer, _, _ = self.evaluate("接下来最早复查的是哪几个？", [previous])
        self.assertEqual(results[0]["matchedCount"], 2)
        self.assertEqual(len(results[0]["rows"]), 1)
        self.assertIn("同日共 2 条", answer)
        _, answer, _, _ = self.evaluate("待复查的巡检异常还有哪些没填复查期限？", [previous])
        self.assertIn("共 1 条", answer)
        self.assertIn("no-date", answer)
