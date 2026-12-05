import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query import conversation, query, settings
from server_app.domains.assistant_query.answer_shape import PlanMismatch
from server_app.domains.assistant_query.capabilities import CAPABILITIES, planner_catalog
from server_app.domains.assistant_query.feedback_records import local_feedback_metric_plan
from server_app.domains.assistant_query.planner_examples import ADMIN_EXAMPLES, EXAMPLE_VERSION, MAX_EXAMPLES
from server_app.domains.assistant_query.verified_readouts import plan_readout
from tests.assistant_acceptance_corpus import ADMIN, CASES, STAFF, create_database, matches

# Ordinary room staff, room-restricted and without cross-room billing access.
ADMIN_ONLY_OR_BILLING = set(
    """
    audit_events billing_adjustments billing_reimbursement_forms billing_rules billing_statement_sources
    billing_statement_versions billing_workflow_attachments billing_workflow_events billing_workflows
    data_quality_issues data_quality_observations data_quality_scans feeding_fee_monthly legacy_billing_statement_lines
    legacy_billing_statements legacy_reimbursement_obligations legacy_reimbursement_records principal_identities
    project_sync_snapshots reception_certificate_runs system_performance system_users
""".split()
)


class AssistantCapabilityTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.db = Path(temporary.name) / "assistant.sqlite"
        create_database(self.db)
        self.catalog = query.describe_catalog(ADMIN, database_path=self.db)

    def test_each_business_source_has_an_authorized_capability_and_runnable_projection(self):
        groups = [name for group in CAPABILITIES for name in group.datasets]
        self.assertCountEqual(groups, query.DATASETS)
        cases = {case.dataset for case in CASES}
        for group in CAPABILITIES:
            self.assertTrue(cases.intersection(group.datasets), group.id)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.row_factory = sqlite3.Row
            settings.save(
                conn,
                ADMIN,
                {
                    "accessMode": "all_users",
                    "allowAllData": False,
                    "allowedUserIds": [],
                    "enabled": True,
                    "expectedUpdatedAt": None,
                },
            )
        catalogs = [(STAFF, query.describe_catalog(STAFF, database_path=self.db)), (ADMIN, self.catalog)]
        for actor, catalog in catalogs:
            with self.subTest(actor=actor["role"]):
                available = set(groups) if actor == ADMIN else set(groups) - ADMIN_ONLY_OR_BILLING
                metadata = planner_catalog(catalog, "")
                self.assertEqual({item["id"] for item in metadata["datasets"]}, available)
                self.assertCountEqual(
                    [name for group in metadata["capabilities"] for name in group["datasets"]], available
                )
                for name, spec in query.DATASETS.items():
                    request = {"dataset": name, "limit": 1, "select": list(spec.key)}
                    if name == "feeding_fee_monthly":
                        request["filters"] = [{"field": "month", "op": "eq", "value": "2026-11"}]
                    if name in available:
                        reply = query.query_data(actor, request, database_path=self.db)
                        self.assertEqual((reply["dataset"], reply["grain"]), (name, spec.grain))
                    else:
                        with self.assertRaises((query.QueryError, PermissionError), msg=name):
                            query.query_data(actor, request, database_path=self.db)
                for term in ["账号", "单据", "数据质量", "上个批次呢"]:
                    prompt = planner_catalog(catalog, term, previous_datasets=["system_users", "billing_workflows"])
                    serialized = json.dumps(prompt, ensure_ascii=False)
                    if actor == STAFF:
                        for name in ADMIN_ONLY_OR_BILLING:
                            self.assertNotIn(f'"{name}"', serialized)
        rooms = query.query_data(STAFF, {"dataset": "rooms", "select": ["name"]}, database_path=self.db)
        self.assertEqual(rooms["rows"], [{"name": "8103"}])

    def test_heldout_questions_retrieve_authoritative_sources_and_reference_facts(self):
        for case in CASES:
            with self.subTest(question=case.question):
                metadata = planner_catalog(self.catalog, case.question)
                self.assertTrue(metadata["selectedCapabilities"])
                self.assertIn(case.dataset, [item["id"] for item in metadata["datasets"]])
                self.assertNotIn(case.question, json.dumps(metadata, ensure_ascii=False))
                answer = query.query_data(ADMIN, {"dataset": case.dataset, **case.request}, database_path=self.db)
                self.assertTrue(matches(case, {"results": [answer]}), answer["rows"])
                if case.follow_up:
                    context = planner_catalog(self.catalog, case.follow_up, previous_datasets=[case.dataset])
                    self.assertIn(case.dataset, [item["id"] for item in context["datasets"]])

    def test_ask_executes_the_reference_plans_and_reports_the_correct_source_and_facts(self):
        # The live evaluator scores model planning separately. Here the database,
        # scope checks, unit checks and answer rendering all run normally.
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(conversation, "ASSISTANT_SMART_QUERY", True),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            for case in CASES:
                plan = {"queries": [{"dataset": case.dataset, **case.request}]}
                with self.subTest(question=case.question), patch.object(conversation, "_plan", return_value=plan):
                    answer = conversation.ask(ADMIN, {"question": case.question}, database_path=self.db)
                    self.assertTrue(matches(case, answer), answer["answer"])
                    self.assertTrue(answer["answer"].strip())
                    self.assertNotEqual(answer["answer"], "查询结果如下。")

    def test_each_group_keeps_empty_details_distinct_from_a_measured_zero(self):
        # Independent counts and details on an empty, authorized slice of every
        # business domain must agree. An empty date window is valid for fees.
        cases = {case.dataset: case for case in CASES}
        for group in CAPABILITIES:
            dataset = next(name for name in group.datasets if name in cases)
            spec = query.DATASETS[dataset]
            field = spec.key[0]
            value = "无此示例登记"
            if dataset == "feeding_fee_monthly":
                filters = [
                    {"field": "month", "op": "eq", "value": "2026-11"},
                    {"field": "status", "op": "eq", "value": value},
                ]
            else:
                filters = [{"field": field, "op": "eq", "value": value}]
            base = {"dataset": dataset, "filters": filters}
            with self.subTest(group=group.id):
                details = query.query_data(ADMIN, {**base, "select": [field]}, database_path=self.db)
                counted = query.query_data(
                    ADMIN, {**base, "metrics": [{"op": "count", "as": "records"}]}, database_path=self.db
                )
                self.assertEqual(details["rows"], [])
                self.assertEqual(counted["rows"], [{"records": 0}])

    def test_unfamiliar_phrasing_receives_the_visible_sources_and_business_definitions(self):
        fallback = planner_catalog(self.catalog, "之前那边有动静吗")
        self.assertIn("receiptDate", fallback["sourceGuide"]["intake_receipts"])
        self.assertTrue(all("example" in group for group in fallback["capabilities"]))
        limited = {
            "datasets": [item for item in self.catalog["datasets"] if item["id"] == "rooms"],
            "limit": self.catalog["limit"],
        }
        metadata = planner_catalog(limited, "之前那边有动静吗")
        self.assertEqual(set(metadata["sourceGuide"]), {"rooms"})
        self.assertEqual([g["datasets"] for g in metadata["capabilities"]], [["rooms"]])
        self.assertNotIn("example", metadata["capabilities"][0])

    def test_cross_domain_question_and_unfamiliar_vocabulary(self):
        matched = planner_catalog(self.catalog, "接收批次分到了哪些检疫批次，各批的来源供应商是什么")
        self.assertEqual(set(matched["selectedCapabilities"]), {"reception", "quarantine"})
        self.assertTrue({"intake_receipts", "quarantine_sources"} <= {item["id"] for item in matched["datasets"]})
        self.assertLess(len(matched["datasets"]), len(self.catalog["datasets"]))
        self.assertEqual(planner_catalog(self.catalog, "之前那边有动静吗")["datasets"], self.catalog["datasets"])
        # Entity and row values belong in the local query engine.
        self.assertNotIn("FORM-72", json.dumps(matched, ensure_ascii=False))

    def test_administration_examples_compile_and_retrieve_nearby_intents(self):
        spellings = {
            "站内吐槽都记了几单": "feedback",
            "有人留过言的有几单": "feedback",
            "留了多少条回帖": "feedback_comments",
            "有几个人碰上同样问题": "feedback_encounters",
            "还有哪些号被停了": "system_users",
            "现在几个号还开着": "system_users",
            "后台动过哪些东西": "audit_events",
        }
        self.assertEqual(EXAMPLE_VERSION, 1)
        for example in ADMIN_EXAMPLES:
            with self.subTest(example=example.question):
                self.assertEqual(query.Query(example.query).name, example.query["dataset"])
        for question, expected in spellings.items():
            with self.subTest(question=question):
                prompt = planner_catalog(self.catalog, question)
                self.assertEqual(prompt["queryExamplesVersion"], EXAMPLE_VERSION)
                self.assertLessEqual(len(prompt["queryExamples"]), MAX_EXAMPLES)
                self.assertEqual(prompt["queryExamples"][0]["queries"][0]["dataset"], expected)
                self.assertIn(expected, {dataset["id"] for dataset in prompt["datasets"]})

    def test_examples_require_the_full_authorized_relation(self):
        visible = {"feedback", "feedback_comments"}
        limited = {
            "datasets": [dataset for dataset in self.catalog["datasets"] if dataset["id"] in visible],
            "limit": self.catalog["limit"],
        }
        matched = planner_catalog(limited, "账号和遇到人数、留言各有多少？")
        examples = matched["queryExamples"]
        self.assertEqual([item["queries"][0]["dataset"] for item in examples], ["feedback_comments"])
        self.assertNotIn("system_users", json.dumps(matched, ensure_ascii=False))
        limited["datasets"] = [dataset for dataset in limited["datasets"] if dataset["id"] == "feedback_comments"]
        self.assertNotIn("queryExamples", planner_catalog(limited, "有几条留言？"))

    def test_encounter_readout_counts_registrants_without_cross_feedback_deduplication(self):
        today = date(2026, 12, 5)
        model = {"dataset": "feedback_encounters", "metrics": [{"op": "count", "as": "records"}]}
        exact = {**model, "filters": [{"field": "feedback.number", "op": "eq", "value": 42}]}
        requests, _, _ = plan_readout("42 号反馈有多少人点了我也遇到？", [exact], None, today)
        self.assertEqual(requests[0]["metrics"], [{"op": "sum", "as": "encounteredPeople", "field": "count"}])
        self.assertEqual(requests[0]["filters"], exact["filters"])
        with self.assertRaisesRegex(PlanMismatch, "各自的登记人数"):
            plan_readout("所有反馈共有多少人点了我也遇到？", [model], None, today)
        requests, _, _ = plan_readout("各条反馈的遇到人数分别是多少？", [model], None, today)
        self.assertEqual(requests, [{"dataset": "feedback_encounters", "select": ["feedback.number", "count"]}])

    def test_numbered_feedback_clarifies_the_metric_before_reusing_its_number(self):
        question = "请问站内反馈编号：４２ 号目前一共有几个？"
        pending = local_feedback_metric_plan(question, None, self.catalog)
        self.assertEqual(pending["clarification"]["field"], "metric")
        self.assertEqual(
            [choice["label"] for choice in pending["clarification"]["options"]],
            ["评论条数", "登记遇到人数", "附件份数"],
        )
        dialogue = {"question": question, "pending": {"field": "metric"}}
        for text, source in (
            ("留言条数。", "feedback_comments"),
            ("那就登记遇到人数", "feedback_encounters"),
            ("多少份附件？", "feedback_attachments"),
        ):
            with self.subTest(text=text):
                plan = local_feedback_metric_plan(text, dialogue, self.catalog)
                self.assertTrue(plan["continuesPrevious"])
                request = plan["queries"][0]
                self.assertEqual(request["dataset"], source)
                self.assertEqual(request["filters"], [{"field": "feedback.number", "op": "eq", "value": 42}])
                query.Query(request)
        self.assertIsNone(local_feedback_metric_plan("另查 43 号的评论", dialogue, self.catalog))
        self.assertIsNone(local_feedback_metric_plan("42 号反馈昨天有几个？", None, self.catalog))
