import json
import sqlite3
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query.business_routes import direct_plan
from server_app.domains.assistant_query.dialogue import new_topic_question
from server_app.domains.assistant_query.grounding import (
    QuestionGrounding,
    RoomResolution,
    calendar_periods,
    ground_question,
    scoped_day_number,
    scoped_day_period,
)
from server_app.domains.assistant_query.model import QueryError
from server_app.domains.assistant_query.query import Query
from tests.assistant_acceptance_corpus import ADMIN, create_database

TODAY = date(2026, 12, 2)
AVAILABLE = {"datasets": [{"id": name} for name in ("intake_receipts", "technical_service_sheets", "feedback")]}


class CalendarGroundingTests(unittest.TestCase):
    def test_named_month_days_and_closed_ranges(self):
        for text, start, end in [
            ("十一月二十七日", "2026-11-27", "2026-11-27"),
            ("去年十一月", "2025-11-01", "2025-11-30"),
            ("二〇二五年十一至十二月", "2025-11-01", "2025-12-31"),
            ("2024年二月", "2024-02-01", "2024-02-29"),
            ("2025年12月31日到一月二号", "2025-12-31", "2026-01-02"),
            ("2026-10-28至31号", "2026-10-28", "2026-10-31"),
            ("本周一到今天", "2026-11-30", "2026-12-02"),
            ("十月二号至今", "2026-10-02", "2026-12-02"),
        ]:
            with self.subTest(text=text):
                (period,) = calendar_periods(text + "的登记", TODAY)
                self.assertEqual((period.text, period.start.isoformat(), period.end.isoformat()), (text, start, end))

    def test_identifiers_invalid_dates_and_ages_are_not_periods(self):
        for text in (
            "编号 R-2026-12-02",
            "批号为2026-12",
            "8月龄",
            "最近三月",
            "11月31日",
        ):
            with self.subTest(text=text):
                self.assertEqual(calendar_periods(text, TODAY), ())

    def test_month_on_sheet_and_receipt_day_bind_the_actual_event(self):
        def read(question, dataset):
            grounding = QuestionGrounding(RoomResolution(), calendar_periods(question, TODAY), question)
            return grounding.apply([{"dataset": dataset}])[0]["filters"][0]

        self.assertEqual(read("十一月份数量表", "quantity_sheets"), {"field": "month", "op": "eq", "value": "2026-11"})
        self.assertEqual(read("11月1日收货", "intake_receipts")["field"], "receiptDate")
        self.assertEqual(scoped_day_period("只看二十七号呢？", date(2024, 2, 1)).start, date(2024, 2, 27))
        self.assertEqual(scoped_day_number("只看31号"), 31)
        self.assertIsNone(scoped_day_period("只看31号", date(2024, 2, 1)))
        self.assertIsNone(scoped_day_number("第24号房间呢？"))


class LocalBusinessRoutesTests(unittest.TestCase):
    def test_scan_finding_totals_and_filtered_issue_lists_have_different_grains(self):
        catalog = {"datasets": [{"id": "data_quality_scans"}]}
        request = direct_plan("历次数据质量核查的发现条数合计是多少？", catalog, TODAY)["queries"][0]
        self.assertEqual(request["metrics"], [{"op": "sum", "as": "total", "field": "findingCount"}])
        for question in ("历次数据核查有多少条发现仍待处理？", "数据核查扫描有几条不重复的发现？"):
            self.assertIsNone(direct_plan(question, catalog, TODAY))

    def test_receipt_counts_and_cages_are_different_measures(self):
        for wording, expected in [
            ("上星期实际签收几次？", {"op": "count", "as": "total"}),
            ("十月二号共到货多少笼？", {"op": "sum", "field": "cardCount", "as": "total"}),
        ]:
            with self.subTest(wording=wording):
                (request,) = direct_plan(wording, AVAILABLE, TODAY)["queries"]
                self.assertEqual(request["dataset"], "intake_receipts")
                self.assertEqual(request["metrics"], [expected])
                self.assertEqual(request["filters"][0]["field"], "receiptDate")

    def test_saved_sheet_header_does_not_require_animal_totals_or_a_person(self):
        catalog = {"datasets": [{"id": "quantity_sheets"}]}
        for question, field in (
            ("请列出上个月数量统计表的实验负责人。", "owner"),
            ("11月哪些房间填过数量表？", "roomName"),
            ("数量统计表的登记人名单", "manager"),
        ):
            with self.subTest(question=question):
                (plan,) = direct_plan(question, catalog, TODAY)["queries"]
                self.assertEqual(plan["select"], [field])
                self.assertEqual(plan["dataset"], "quantity_sheets")
        self.assertIsNone(direct_plan("11月只有生物岛哪些房间填过数量表？", catalog, TODAY))
        self.assertIsNone(direct_plan("数量统计表里面还有多少只动物？", catalog, TODAY))
        self.assertIsNone(direct_plan("数量表的登记人名单", {"datasets": []}, TODAY))

    def test_store_group_and_metric_independently(self):
        for question, dimension, op in [
            ("各设施的技术服务费合计多少元？", "facility", "sum"),
            ("反馈按模块各有几条？", "module", "count"),
        ]:
            with self.subTest(question=question):
                (request,) = direct_plan(question, AVAILABLE, TODAY)["queries"]
                self.assertEqual(request["groupBy"], [dimension])
                self.assertEqual(request["metrics"][0]["op"], op)
                self.assertNotIn("select", request)

    def test_unknown_scope_and_unsupported_units_go_to_planner(self):
        for question in (
            "按设施分别列出周老师组的技术服务费",
            "生物岛的技术服务费是多少元？",
            "二月一号技术服务费合计多少元？",
            "反馈按模块有几条，总共多少条？",
            "有多少条反馈没处理？",
            "兔子实际收货几笼？",
            "11月2日接收了几笼，几只？",
            "还没签收的有几笼？",
        ):
            with self.subTest(question=question):
                self.assertIsNone(direct_plan(question, AVAILABLE, TODAY))
        self.assertIsNone(direct_plan("收货几次", {"datasets": []}, TODAY))


class AssistantBusinessBoundaryTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "facility.sqlite"
        create_database(self.db)

    def test_signed_statements_workflows_and_registered_forms_have_distinct_grains(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for key, payload in [
                (
                    "both",
                    {
                        "signedStatementReturned": True,
                        "reimbursementFormReturned": True,
                        "reimbursementForms": [
                            {"formNo": "SYN-1", "amount": 7.10},
                            {"formNo": "SYN-2", "amount": 12.30},
                        ],
                    },
                ),
                ("unsigned", {"signedStatementReturned": False, "reimbursementFormReturned": False}),
                ("older", {}),
            ]:
                conn.execute(
                    "INSERT INTO billing_workflows(id,business_key,iacuc,month,source_type,workflow_status,payload)"
                    " VALUES (?,?,?,?,'quantity_sheet','statement_archived',?)",
                    (key, "synthetic-" + key, "", "2024-04", json.dumps(payload)),
                )
        with patch.object(conversation, "_call_model", side_effect=AssertionError("unexpected remote call")):
            forms = self.ask("2024年4月交回的报销单一共几张？")
            self.assertEqual(forms["results"][0]["rows"], [{"records": 2}])
            sums = self.ask("2024年4月交回的报销单登记金额是多少元？")
            self.assertAlmostEqual(sums["results"][0]["rows"][0]["amount"], 19.4)
            pending = self.ask("2024年4月有几个流程的签字结算单还没交回来？")
            self.assertEqual(pending["results"][0]["rows"], [{"records": 1}])
            self.assertEqual(pending["results"][0]["dataset"], "billing_workflows")
            unclear = self.ask("2024年4月还有几张报销单没交回？")
            self.assertIn("clarification", unclear)

    def ask(self, question):
        return conversation.ask(ADMIN, {"question": question}, database_path=self.db)

    def test_spoken_topic_switch_discards_previous_subject_and_uses_new_measure(self):
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("unexpected remote call")),
        ):
            previous = self.ask("11月接收了几笼？")
            current = conversation.ask(
                ADMIN,
                {
                    "question": "另外问一个问题，按模块统计反馈有几条？",
                    "dialogue": previous["dialogue"],
                    "history": [{"role": "user", "content": "11月接收了几笼？"}],
                    "record": {"token": "2" * 32},
                },
                database_path=self.db,
            )
        self.assertEqual(current["dialogue"]["datasets"], ["feedback"])
        self.assertEqual(current["dialogue"]["transition"], "new")
        self.assertEqual(
            {row["module"]: row["total"] for row in current["results"][0]["rows"]}, {"reports": 2, "help": 1}
        )
        self.assertIsNone(new_topic_question("换个问题，它们现在分别有几笼？"))

    def test_verified_measure_is_reused_locally_for_a_date_only_refinement(self):
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("unexpected remote call")),
        ):
            previous = self.ask("请把十一月签收的笼数汇总一下")
            for question in ("只查11月24日呢？", "24号呢？"):
                answer = conversation.ask(
                    ADMIN,
                    {"question": question, "dialogue": previous["dialogue"]},
                    database_path=self.db,
                )
                self.assertIn("3 笼", answer["answer"])
                self.assertIn("2026-11-24", str(answer["evidence"]["scopeLabels"]))

    def test_global_task_counts_are_distinct_from_expected_weekly_animals(self):
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("deterministic question")),
        ):
            completed = self.ask("12月1日以前已经入房的任务有多少条？")
            self.assertEqual(completed["results"][0]["dataset"], "placement_tasks")
            self.assertIn("1", completed["answer"])
            self.assertNotIn("arrivalContext", completed)
            later = self.ask("11月30日之后已经入房的任务有多少条？")
            self.assertIn("0", later["answer"])
            room = self.ask("8103这周会到多少动物？")
            self.assertIn("3 笼", room["answer"])

    def test_document_number_matching_a_visible_room_remains_a_document(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("INSERT INTO rooms(id,name,payload) VALUES ('collision','DOC-904','{}')")
            conn.execute("UPDATE reimbursement_claims SET document_number='DOC-904'")
        plan = {
            "queries": [
                {
                    "dataset": "legacy_reimbursement_claims",
                    "select": ["owner"],
                    "filters": [{"field": "documentNumber", "op": "eq", "value": "DOC-904"}],
                }
            ]
        }
        with (
            patch.object(conversation, "_plan", return_value=plan),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            answer = self.ask("旧台账里 DOC-904 的经费负责人是谁？")
        self.assertFalse(answer.get("clarification"))
        self.assertIn("夏乙", answer["answer"])

    def test_room_and_document_terms_bind_only_their_own_identifiers(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("INSERT INTO rooms(id,name,payload) VALUES ('doc-id','REF-737','{}')")
            conn.execute("INSERT INTO rooms(id,name,payload) VALUES ('short','R402','{}')")
        for question, expected in [
            ("8103的巡检记录有哪些编号？", "room-A"),
            ("8103的巡检记录是否有报告编号 REF-737？", "room-A"),
            ("批号 R402 对应饲养间 8208 的进驻任务有哪些？", "room-B"),
            ("筛查 REF-737 的进房记录", None),
            ("REF-737 的巡检报告有几张？", None),
            ("旧报销 R402 呢？", None),
            ("R402的入房任务里哪些有批号？", "short"),
            ("解析 2026 年的报告编号 REF-737", None),
        ]:
            with self.subTest(question=question):
                ground = ground_question(ADMIN, question, TODAY, database_path=self.db)
                self.assertEqual(ground.room.id, expected)
                self.assertFalse(ground.clarification)

    def test_room_alias_with_movement_and_quantity_in_separate_clauses(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("INSERT INTO rooms(id,name,payload) VALUES ('separate','屏障区 C403','{}')")
            conn.execute("INSERT INTO rooms(id,name,payload) VALUES ('letter','屏障区 A1','{}')")
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("local room resolution")),
        ):
            for alias, room in [("C403", "separate"), ("A1", "letter")]:
                result = self.ask(f"这周预计转入的动物，合计有多少笼要去 {alias}？")
                self.assertFalse(result.get("clarification"))
                self.assertEqual(result["arrivalContext"]["roomId"], room)

    def test_arrival_open_week_boundary_does_not_answer_just_the_anchor_week(self):
        with patch.object(conversation, "business_today", return_value=TODAY):
            answer = self.ask("8103这周之后会到多少动物？")
        self.assertTrue(answer.get("clarification"))
        self.assertNotIn("arrivalContext", answer)

    def test_one_sided_periods_cannot_be_proven_by_a_point_lookup(self):
        for question, expected in [
            ("晚于去年10月的收货记录", ("gt", "2025-10-31")),
            ("今年11月及以前的收货记录", ("lte", "2026-11-30")),
            ("不早于11月5日的收货记录", ("gte", "2026-11-05")),
        ]:
            with self.subTest(question=question):
                grounding = QuestionGrounding(RoomResolution(), calendar_periods(question, TODAY), question)
                (q,) = grounding.apply([{"dataset": "intake_receipts"}])
                (item,) = q["filters"]
                self.assertEqual((item["op"], item["value"]), expected)
                with self.assertRaises(QueryError):
                    grounding.apply([{"dataset": "intake_receipts", "filters": [{**item, "op": "eq"}]}])
        (since,) = calendar_periods("11月5日以来", TODAY)
        self.assertEqual((since.start, since.end, since.bound), (date(2026, 11, 5), TODAY, None))

    def test_open_timestamp_bound_is_evaluated_at_shanghai_midnight(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.row_factory = sqlite3.Row
            conn.execute("UPDATE feedback SET created_at='2026-08-07T15:59:59Z' WHERE id='feedback-1'")
            conn.execute("UPDATE feedback SET created_at='2026-08-07T16:00:00Z' WHERE id='feedback-2'")
            conn.execute("UPDATE feedback SET created_at='2026-08-08T16:00:00Z' WHERE id='feedback-3'")
            for phrase, expected_count in [("8月7日之后", 2), ("截至8月7日", 1), ("早于8月7日", 0), ("自8月7日起", 3)]:
                question = f"{phrase}的反馈多少条？"
                grounding = QuestionGrounding(RoomResolution(), calendar_periods(question, TODAY), question)
                (request,) = grounding.apply([{"dataset": "feedback", "metrics": [{"op": "count", "as": "n"}]}])
                with self.subTest(question=question):
                    obj = Query(request)
                    self.assertEqual(obj.execute(conn, lambda: None, {})["rows"], [{"n": expected_count}])
        with self.assertRaises(QueryError):
            Query({"dataset": "feedback", "filters": [{"field": "createdAt", "op": "during", "value": [None, None]}]})
