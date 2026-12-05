import json
import sqlite3
import unittest
from contextlib import closing
from datetime import date
from unittest.mock import patch

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query.model import QueryError
from server_app.domains.assistant_query.planner_repair import QueryRepair, repair_context
from server_app.domains.assistant_query.query import describe_catalog
from tests import test_assistant_query as fixtures


class AssistantReviewTests(unittest.TestCase):
    setUp = fixtures.AssistantQueryTests.setUp

    def ask(self, question, **kwargs):
        return conversation.ask(fixtures.ADMIN, {"question": question, **kwargs}, database_path=self.db)

    def test_retry_diagnosis_contains_only_authorized_schema_and_fixed_error_text(self):
        catalog = describe_catalog(fixtures.ADMIN, database_path=self.db)
        catalog["datasets"] = [s for s in catalog["datasets"] if s["id"] == "placement_tasks"]
        invalid = "私有笼卡标记"
        plan = {
            "queries": [
                {
                    "dataset": "placement_tasks",
                    "select": ["actualMoveInDate", invalid, None],
                    "filters": [{"field": "status", "value": invalid}],
                    "metrics": [{"op": "count", "as": invalid}, {"op": [], "field": invalid}],
                },
                {"dataset": "rooms", "select": ["id"]},
            ]
        }
        conflict = "查询使用的日期与提问所指业务事件不同"
        error = QueryRepair("scope")
        error.__cause__ = QueryError(conflict)
        retry = repair_context({}, error, plan, catalog)
        self.assertEqual(retry["repairAdvice"], conflict)
        self.assertEqual(
            retry["rejectedQuerySchema"],
            [
                {
                    "dataset": "placement_tasks",
                    "select": ["actualMoveInDate"],
                    "filters": ["status"],
                    "metrics": [{"op": "count"}],
                }
            ],
        )
        error.__cause__ = QueryError(invalid)
        self.assertNotIn("repairAdvice", repair_context({}, error, plan, catalog))

    def test_structured_known_period_is_repaired_and_missing_metric_is_saved(self):
        redundant = {"clarification": {"field": "period", "title": "要查哪一段时间？"}}
        needed = {"clarification": {"field": "metric", "title": "要查反馈条数还是评论条数？"}}
        with patch.object(conversation, "_plan", side_effect=[redundant, needed]) as plan:
            answer = self.ask("2026年11月的反馈情况怎么样？")
        self.assertEqual(plan.call_count, 2)
        self.assertEqual(answer["clarification"], needed["clarification"])
        self.assertEqual(answer["dialogue"]["pending"], {"field": "metric"})
        self.assertEqual(answer["dialogue"]["transition"], "new")

    def test_incorrect_unit_is_repaired_once_before_reading(self):
        wrong = {"queries": [{"dataset": "intake_batches", "metrics": [{"op": "count", "as": "total"}]}]}
        corrected = {
            "queries": [{"dataset": "intake_batches", "metrics": [{"op": "sum", "field": "quantity", "as": "animals"}]}]
        }
        with (
            patch.object(conversation, "_plan", side_effect=[wrong, corrected]) as plan,
            patch.object(conversation, "_review", return_value={"status": "ok"}) as review,
            patch.object(conversation, "run_queries", wraps=conversation.run_queries) as run,
        ):
            answer = self.ask("预约的批次总共有多少只？")
        self.assertEqual(answer["evidence"]["completeness"], "empty")
        self.assertEqual(plan.call_count, 2)
        self.assertEqual(plan.call_args.args[-1]["repairReason"], "animal_unit")
        self.assertEqual(
            plan.call_args.args[-1]["rejectedQuerySchema"],
            [{"dataset": "intake_batches", "metrics": [{"op": "count"}]}],
        )
        self.assertEqual((run.call_count, review.call_count), (1, 1))
        with patch.object(conversation, "_plan", return_value=wrong) as plan:
            stopped = self.ask("预约的批次总共有多少只？")
        self.assertFalse(stopped["results"])
        self.assertEqual(stopped["evidence"]["completeness"], "unknown")
        self.assertEqual(plan.call_count, 2)

    def test_failed_plan_offers_recovery_in_the_correct_topic(self):
        previous = {"question": "按设施核对房间数量", "datasets": ["rooms"], "queryToken": "a" * 32}
        question = "能核对登记情况吗？"
        for continues in (True, False):
            with (
                self.subTest(continues=continues),
                patch.object(
                    conversation,
                    "_plan",
                    return_value={
                        "clarification": "",
                        "continuesPrevious": continues,
                    },
                ) as plan,
                patch.object(conversation, "run_queries") as run,
            ):
                answer = self.ask(question, dialogue=previous)
                self.assertEqual(plan.call_count, 2)
                run.assert_not_called()
                self.assertEqual(answer["results"], [])
                self.assertEqual(answer["evidence"]["completeness"], "unknown")
                self.assertTrue(answer["clarification"]["description"])
                self.assertEqual(answer["dialogue"]["question"], previous["question"] if continues else question)
                self.assertEqual(answer["dialogue"].get("queryToken"), previous["queryToken"] if continues else None)

    def test_review_can_replace_a_plan_and_does_not_receive_sensitive_results(self):
        first = {
            "queries": [
                {"dataset": "occupancies", "groupBy": ["pi"], "metrics": [{"op": "count", "as": "privateAlias"}]}
            ]
        }
        second = {
            "queries": [
                {
                    "dataset": "occupancies",
                    "groupBy": ["pi"],
                    "metrics": [{"op": "countDistinct", "field": "slotId", "as": "bySlot"}],
                }
            ]
        }
        with (
            patch.object(conversation, "_plan", return_value=first) as plan,
            patch.object(
                conversation,
                "_review",
                side_effect=[{"status": "revise", "reason": "grain", "plan": second}, {"status": "ok"}],
            ) as review,
            patch.object(conversation, "run_queries", wraps=conversation.run_queries) as run,
        ):
            answer = self.ask("按负责人比较笼位占用记录")
        self.assertEqual((plan.call_count, review.call_count, run.call_count), (1, 2, 2))
        self.assertTrue(all("bySlot" in row for row in answer["results"][0]["rows"]))
        for call in review.call_args_list:
            meta = json.dumps(call.args[-1], ensure_ascii=False)
            for value in ("privateAlias", "bySlot", "张三", "PRIVATE_ROW_NOTE", "reference"):
                self.assertNotIn(value, meta)
        with (
            patch.object(conversation, "_plan", return_value=first),
            patch.object(conversation, "_review", return_value={"status": "revise", "reason": "grain", "plan": first}),
            patch.object(conversation, "run_queries", wraps=conversation.run_queries) as run,
        ):
            stopped = self.ask("按负责人比较笼位占用记录")
        self.assertEqual(stopped["evidence"]["completeness"], "unknown")
        self.assertEqual(run.call_count, 1)

    def test_review_provider_failure_preserves_data_completeness(self):
        plan = {"queries": [{"dataset": "system_users", "groupBy": ["role"], "metrics": [{"op": "count", "as": "n"}]}]}
        with (
            patch.object(conversation, "_plan", return_value=plan),
            patch.object(conversation, "_review", side_effect=conversation.AssistantModelError(code="model_timeout")),
        ):
            reply = self.ask("系统账号按角色分别登记了多少？")
        self.assertTrue(reply["results"][0]["rows"])
        self.assertEqual(reply["evidence"]["dataCompleteness"], "complete")
        self.assertEqual(reply["evidence"]["coverage"], "complete")
        self.assertEqual(reply["evidence"]["reviewStatus"], "unavailable")

    def test_review_time_permission_change_blocks_result(self):
        first = {"queries": [{"dataset": "rooms", "groupBy": ["facility"], "metrics": [{"op": "count", "as": "n"}]}]}

        def revoke(*args):
            with closing(sqlite3.connect(self.db)) as conn:
                conn.execute("UPDATE users SET active=0 WHERE id=?", (fixtures.ADMIN["id"],))
                conn.commit()
            return {"status": "ok"}

        with (
            patch.object(conversation, "_plan", return_value=first),
            patch.object(conversation, "_review", side_effect=revoke),
            self.assertRaises(PermissionError),
        ):
            self.ask("分设施看房间数")

    def test_disabled_flag_keeps_legacy_route_and_opaque_scope_stays_local(self):
        plan = {
            "queries": [
                {"dataset": "slots", "filters": [{"field": "available", "op": "eq", "value": True}], "select": ["id"]}
            ]
        }
        with (
            patch.object(conversation, "ASSISTANT_SMART_QUERY", False),
            patch.object(conversation, "_plan", return_value=plan),
        ):
            legacy = self.ask("空位记录有哪些")
        self.assertNotIn("evidence", legacy)
        self.assertNotIn("queryToken", legacy["dialogue"])
        with patch.object(conversation, "_plan", return_value=plan):
            smart = self.ask("空位记录有哪些")
        token = smart["dialogue"]["queryToken"]
        follow = {"queries": [{"dataset": "slots", "select": ["id"]}], "continuesPrevious": True}
        with patch.object(conversation, "_plan", return_value=follow) as planner:
            same = self.ask("只要编号", dialogue=smart["dialogue"])
        self.assertEqual(smart["results"][0]["rows"], same["results"][0]["rows"])
        self.assertNotIn(token, str(planner.call_args))

    def test_obvious_relative_week_clarification_gets_corrected(self):
        month_end = date(2026, 12, 2)
        correction = {"queries": [{"dataset": "intake_receipts", "select": ["receiptDate"]}]}
        with (
            patch.object(conversation, "business_today", return_value=month_end),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
            patch.object(
                conversation, "_plan", side_effect=[{"clarification": "这周是哪几天？"}, correction]
            ) as planner,
        ):
            answer = self.ask("这周实际接收记录有哪些？")
        self.assertNotIn("clarification", answer)
        self.assertEqual(planner.call_args.args[-1]["repairReason"], "resolved_scope")
        self.assertEqual(answer["evidence"]["completeness"], "empty")

    def test_date_only_followup_uses_previous_receipt_event(self):
        date_field = "receiptDate"
        detail = {"dataset": "intake_receipts", "select": [date_field]}
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(
                conversation,
                "_plan",
                side_effect=[{"queries": [detail]}, {"queries": [detail], "continuesPrevious": True}],
            ),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
            patch.object(conversation, "run_queries", wraps=conversation.run_queries) as run,
        ):
            first = self.ask("这周实际接收记录有哪些？")
            following = self.ask("那下周呢？", dialogue=first["dialogue"])
        self.assertNotIn("clarification", following)
        self.assertEqual(run.call_count, 2)
        self.assertEqual(
            run.call_args.args[1][0]["filters"],
            [{"field": "receiptDate", "op": "during", "value": ["2026-12-07", "2026-12-13"]}],
        )

    def test_review_correction_cannot_drop_prior_private_filters(self):
        first = {
            "dataset": "occupancies",
            "filters": [{"field": "pi", "op": "person", "value": "张三"}],
            "select": ["pi", "animalCount"],
        }
        change = {"dataset": "occupancies", "groupBy": ["roomId"], "metrics": [{"op": "count", "as": "rows"}]}
        corrected = {**change, "metrics": [{"op": "countDistinct", "field": "slotId", "as": "cages"}]}
        with (
            patch.object(
                conversation,
                "_plan",
                side_effect=[{"queries": [first]}, {"queries": [change], "continuesPrevious": True}],
            ),
            patch.object(
                conversation,
                "_review",
                side_effect=[
                    {"status": "ok"},
                    {"status": "revise", "reason": "grain", "plan": {"queries": [corrected]}},
                    {"status": "ok"},
                ],
            ),
            patch.object(conversation, "run_queries", wraps=conversation.run_queries) as run,
        ):
            initial = self.ask("查看张三名下的占用记录")
            final = self.ask("按房间比较呢", dialogue=initial["dialogue"])
        self.assertEqual(final["dialogue"]["question"], initial["dialogue"]["question"])
        self.assertEqual(run.call_count, 3)
        self.assertIn(first["filters"][0], run.call_args.args[1][0]["filters"])

    def test_elliptical_same_source_projection_retains_the_previous_actor_filter(self):
        original = {
            "dataset": "occupancies",
            "select": ["pi", "animalCount"],
            "filters": [{"field": "pi", "op": "person", "value": "张三"}],
        }
        revised = {"queries": [{"dataset": "occupancies", "select": ["animalCount"]}], "continuesPrevious": False}
        with (
            patch.object(conversation, "_plan", side_effect=[{"queries": [original]}, revised]),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
            patch.object(conversation, "run_queries", wraps=conversation.run_queries) as reads,
        ):
            first = self.ask("查看张三的占用记录")
            second = self.ask("只要登记只数", dialogue=first["dialogue"])
        self.assertEqual(first["dialogue"]["question"], second["dialogue"]["question"])
        self.assertIn(original["filters"][0], reads.call_args.args[1][0]["filters"])

    def test_dated_existence_filter_needs_no_nested_predicates(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for key, cards in (("has-card", [{"id": "c1"}]), ("missing-card", [])):
                conn.execute(
                    "INSERT INTO intake_batches(id,batch_no,status,intake_date,updated_at,payload) VALUES (?,?,'draft',?,?,?)",
                    (key, key, "2026-12-02", "2026-12-02", json.dumps({"cards": cards})),
                )
        query = {"dataset": "intake_batches", "select": ["batchNo"], "whereRelated": [{"relation": "cards"}]}
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(conversation, "_plan", return_value={"queries": [query]}),
            patch.object(conversation, "_review", return_value={"status": "ok"}) as review,
        ):
            answer = self.ask("今天预约的批次里，哪些有笼卡？请列出批号。")
        self.assertEqual(answer["results"][0]["rows"], [{"batchNo": "has-card"}])
        metadata = review.call_args.args[-1]["queries"][0]
        self.assertTrue(metadata["answerCoverage"]["periodMatched"])
        self.assertEqual(metadata["whereRelated"], [{"relation": "cards", "filters": []}])
        self.assertNotIn("has-card", json.dumps(metadata))
