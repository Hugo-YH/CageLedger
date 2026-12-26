import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query import conversation, paging
from server_app.domains.assistant_query.dialogue import planner_dialogue, read_dialogue, with_dialogue
from server_app.domains.assistant_query.grounding import ground_question
from server_app.domains.assistant_query.model import QueryError
from server_app.domains.assistant_query.query import authorized_snapshot, query_page
from server_app.domains.assistant_query.query_continuity import continue_queries, remember_scope
from server_app.domains.assistant_query.query_refinement import (
    FollowUpClarification,
    corrected_calendar_question,
    generic_follow_up_queries,
    local_date_follow_up,
)
from server_app.domains.assistant_query.references import read_focus
from server_app.persistence.bootstrap import initialize_schema

ACTOR = {"id": "admin", "role": "admin", "active": True}


def condition(field, value, op="eq"):
    return {"field": field, "op": op, "value": value}


class GenericContinuityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "scope.sqlite"
        with closing(sqlite3.connect(self.db)) as conn, patch("server_app.persistence.bootstrap.ensure_seed_images"):
            conn.row_factory = sqlite3.Row
            initialize_schema(conn)
            conn.execute("UPDATE users SET id = ? WHERE role = 'admin'", (ACTOR["id"],))
            conn.commit()

    def save(self, *requests, room=None):
        return remember_scope(ACTOR, requests, room_id=room, database_path=self.db)

    def resume(self, token, request, question, *, room=None, replacement_room_id=None, periods=()):
        dialogue = {"question": "刚才查询的范围", "queryToken": token}
        return continue_queries(
            ACTOR,
            dialogue,
            [request],
            question,
            room_id=room,
            database_path=self.db,
            replacement_room_id=replacement_room_id,
            periods=periods,
        )[0]

    def test_spoken_date_changes_repeat_the_receipt_measure_and_preserve_supplier(self):
        dates = ("2026-08-24", "2026-08-25", "2026-08-24")
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for n, (day, cages, supplier) in enumerate(zip(dates, (8, 11, 40), ("甲", "甲", "乙"), strict=True)):
                payload = json.dumps({"receipts": [{"id": str(n), "actualReceiptDate": day, "cardCount": cages}]})
                conn.execute(
                    "INSERT INTO intake_batches(id,batch_no,status,updated_at,payload,supplier) VALUES(?,?,'received','v',?,?)",
                    (str(n), "AB" + str(n), payload, supplier),
                )
        request = {
            "dataset": "intake_receipts",
            "filters": [condition("receiptDate", dates[1]), condition("batch.supplier", "甲")],
            "metrics": [{"op": "sum", "field": "cardCount", "as": "cages"}],
        }
        token = self.save(request)
        previous = {"question": "上一统计日甲供应商接收了几笼？", "datasets": ["intake_receipts"], "queryToken": token}
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 8, 26)),
            patch.object(conversation, "_plan", side_effect=AssertionError("unexpected model call")),
        ):
            for text in (
                "换到24日吧",
                "那前天的呢",
                "把日期改到8月24号再算一遍",
                "统计日期换到前天，其他条件照旧",
                "不是25号，是24号",
            ):
                with self.subTest(text=text):
                    result = conversation.ask(ACTOR, {"question": text, "dialogue": previous}, database_path=self.db)
                    self.assertIn("8 笼", result["answer"])
                    self.assertEqual(result["results"][0]["dataset"], "intake_receipts")
                    self.assertIn("2026-08-24", str(result["evidence"]["items"]))
            for phrase in (
                "换个日期到24号呢，还是算实际接收的笼数",
                "把日期改成前天吧，收货一共多少笼",
                "那8月24号呢，接收笼数还是按原来算",
            ):
                with self.subTest(phrase=phrase):
                    result = conversation.ask(ACTOR, {"question": phrase, "dialogue": previous}, database_path=self.db)
                    self.assertIn("8 笼", result["answer"])
                    self.assertIn("2026-08-24", str(result["evidence"]["items"]))
            events = {**request, "metrics": [{"op": "count", "as": "events"}]}
            other = {**previous, "queryToken": self.save(events)}
            counted = conversation.ask(
                ACTOR, {"question": "那24号呢，实际接收了几次？", "dialogue": other}, database_path=self.db
            )
            self.assertEqual(counted["results"][0]["rows"], [{"events": 1}])
        for token, changed in (
            (previous, "那24号呢，实际接收了几次"),
            (other, "那24号呢，实际接收了几笼"),
            (previous, "那24号呢，乙供应商实际接收几笼"),
            (previous, "那24号呢，计划接收了几笼"),
            (previous, "那24号呢，实际接收的笼数按品系分组"),
        ):
            self.assertIsNone(local_date_follow_up(changed, (), actor=ACTOR, dialogue=token, database_path=self.db))
        self.assertIsNone(local_date_follow_up("改到前天只查乙供应商", ()))
        self.assertIsNone(local_date_follow_up("换24日的动物只数", ()))

    def test_add_group_or_species_and_change_time_preserve_independent_conditions(self):
        subject = condition("pi", "内部人员", "person")
        dates = [condition("intakeDate", "2026-11-23", "gte"), condition("intakeDate", "2026-11-29", "lte")]
        first = {"dataset": "intake_batches", "filters": [subject, *dates]}
        token = self.save(first)
        grouped = {"dataset": "intake_batches", "groupBy": ["strain"], "metrics": [{"op": "count", "as": "n"}]}
        self.assertEqual(self.resume(token, grouped, "按品系呢"), {**grouped, "filters": first["filters"]})

        item = self.resume(token, {**grouped, "filters": [condition("species", "mouse")]}, "只看小鼠")
        self.assertEqual(item["filters"], [condition("species", "mouse"), subject, *dates])
        next_dates = [condition("intakeDate", "2026-12-07", "gte"), condition("intakeDate", "2026-12-13", "lte")]
        later = self.resume(self.save(item), {**grouped, "filters": next_dates}, "那下周呢")
        self.assertEqual(later["filters"], [*next_dates, condition("species", "mouse"), subject])
        all_species = self.resume(self.save(later), grouped, "所有物种的呢")
        self.assertEqual(all_species["filters"], [*next_dates, subject])

    def test_next_week_rebinds_the_original_receipt_event_when_model_omits_or_echoes_dates(self):
        question = "那下周呢？"
        grounding = ground_question(ACTOR, question, date(2026, 12, 2), database_path=self.db)
        old = condition("receiptDate", ["2026-11-30", "2026-12-06"], "during")
        new = condition("receiptDate", ["2026-12-07", "2026-12-13"], "during")
        token = self.save({"dataset": "intake_receipts", "filters": [old]})
        for planned in ([], [old]):
            with self.subTest(planned=planned):
                request = {"dataset": "intake_receipts", "filters": planned}
                resumed = self.resume(token, request, question, periods=grounding.periods)
                self.assertEqual(grounding.apply([resumed])[0]["filters"], [new])

        linked = self.save({"dataset": "intake_batches", "whereRelated": [{"relation": "receipts", "filters": [old]}]})
        resumed = self.resume(linked, {"dataset": "intake_batches"}, question, periods=grounding.periods)
        self.assertEqual(grounding.apply([resumed])[0]["whereRelated"], [{"relation": "receipts", "filters": [new]}])

        ambiguous = self.save({"dataset": "intake_receipts", "filters": [old, {**old, "field": "plannedMoveInDate"}]})
        with self.assertRaisesRegex(QueryError, "哪一个业务日期"):
            self.resume(ambiguous, {"dataset": "intake_receipts"}, question, periods=grounding.periods)

    def test_filter_or_group_refinement_keeps_the_measure_without_sending_it_to_the_model(self):
        metric = {"op": "sum", "field": "quantity", "as": "headcount"}
        first = {"dataset": "intake_batches", "metrics": [metric], "groupBy": ["pi"]}
        grouped = self.resume(self.save(first), {"dataset": "intake_batches", "groupBy": ["species"]}, "那按物种呢")
        self.assertEqual(grouped, {**first, "groupBy": ["species"]})
        details = {"dataset": "intake_batches", "select": ["batchNo"]}
        self.assertEqual(self.resume(self.save(grouped), details, "列出明细"), details)
        total = self.resume(self.save(grouped), {"dataset": "intake_batches"}, "看总计")
        self.assertEqual(total, {"dataset": "intake_batches", "metrics": [metric]})

    def test_model_cannot_drop_scope_or_change_an_unmentioned_person(self):
        pi = condition("pi", "前次人员", "person")
        token = self.save({"dataset": "intake_batches", "filters": [pi]})
        with self.assertRaisesRegex(QueryError, "更换"):
            self.resume(
                token, {"dataset": "intake_batches", "filters": [condition("pi", "错配", "person")]}, "按品系呢"
            )
        receipt = self.resume(token, {"dataset": "intake_receipts"}, "分别按到货日看呢")
        self.assertEqual(receipt["filters"], [{**pi, "field": "batch.pi"}])
        with self.assertRaisesRegex(QueryError, "来源"):
            self.resume(token, {"dataset": "feedback"}, "换个视图呢")

    def test_a_newly_resolved_room_replaces_the_old_text_room_for_all_sources(self):
        status = condition("status", "active")
        for dataset, field in (("rooms", "id"), ("occupancies", "roomId")):
            with self.subTest(dataset=dataset):
                original = [condition(field, "first-room")]
                if dataset == "occupancies":
                    original.append(status)
                token = self.save({"dataset": dataset, "filters": original})
                switched = self.resume(token, {"dataset": dataset}, "换成8104呢", replacement_room_id="second-room")
                self.assertEqual(switched.get("filters", []), [item for item in original if item["field"] != field])

    def test_related_filters_keep_original_exists_semantics_and_multi_scope_asks(self):
        pi = condition("pi", "前次人员", "person")
        related = {"relation": "receipts", "filters": [condition("receiptDate", "2026-11-23")]}
        token = self.save({"dataset": "intake_batches", "filters": [pi], "whereRelated": [related]})
        expanded = {"relation": "receipts", "filters": [condition("cardCount", 2)]}
        resumed = self.resume(token, {"dataset": "intake_batches", "whereRelated": [expanded]}, "其中只要2笼的")
        self.assertEqual(resumed["whereRelated"][0]["filters"], [*expanded["filters"], *related["filters"]])
        ambiguous = self.save(
            {"dataset": "intake_batches", "filters": [pi]},
            {"dataset": "intake_batches", "filters": [condition("pi", "另一位", "person")]},
        )
        with self.assertRaisesRegex(QueryError, "多组条件"):
            self.resume(ambiguous, {"dataset": "intake_batches"}, "里面有几位负责人")

    def test_room_scope_references_expire_change_authorization_and_stay_out_of_model(self):
        token = self.save({"dataset": "rooms", "select": ["name"]}, room="a")
        dialogue = read_dialogue({"question": "房间列表", "queryToken": token, "datasets": ["rooms"]})
        self.assertNotIn(token, json.dumps(planner_dialogue(dialogue)))
        private_title = {
            "clarification": {"title": "选择内部房间名称"},
            "arrivalContext": {"week": "this"},
            "results": [],
        }
        reply = with_dialogue(private_title, "8103呢", dialogue)
        self.assertNotIn("内部房间名称", str(planner_dialogue(reply["dialogue"])))
        self.assertIn("内部房间名称", reply["clarification"]["title"])
        clarification = {"clarification": {"title": "哪一组？"}, "results": []}
        self.assertEqual(
            with_dialogue(clarification, "下一组", dialogue, continues=True)["dialogue"]["queryToken"], token
        )
        self.assertNotIn("queryToken", with_dialogue(clarification, "独立问题", dialogue)["dialogue"])
        with self.assertRaisesRegex(QueryError, "饲养间已变化"):
            self.resume(token, {"dataset": "rooms"}, "上周呢", room=None)

        with authorized_snapshot(ACTOR, database_path=self.db) as (_, _, access):
            page_token = paging.remember_query({"dataset": "rooms"}, access, None)
            with self.assertRaisesRegex(QueryError, "本次操作"):
                query_page(ACTOR, {"token": token, "offset": 0}, database_path=self.db)
            with self.assertRaisesRegex(QueryError, "本次操作"):
                read_focus(ACTOR, None, {"token": token}, self.db)
            with self.assertRaisesRegex(QueryError, "本次操作"):
                self.resume(page_token, {"dataset": "rooms"}, "上周呢")
            with self.assertRaises(PermissionError):
                changed = type(access)(access.account_id, frozenset({"a"}), False)
                paging.read_reference(token, changed, dialogue_scope=True)
            with self.assertRaises(paging.PageExpired):
                other = type(access)("other", access.room_ids, access.billing_allowed)
                paging.read_reference(token, other, dialogue_scope=True)
            with patch.object(paging, "monotonic", return_value=10**12), self.assertRaises(paging.PageExpired):
                self.resume(token, {"dataset": "rooms"}, "上周呢", room="a")
        self.assertTrue(self.save({"dataset": "rooms", "select": ["name"]}))

    def change(self, token, update, question, *, room=None):
        dialogue = {"question": "之前的查询", "queryToken": token}
        proposals = generic_follow_up_queries(
            ACTOR,
            dialogue,
            update,
            question,
            date(2026, 12, 2),
            room_id=room,
            database_path=self.db,
        )
        return continue_queries(ACTOR, dialogue, proposals, question, room_id=room, database_path=self.db)

    def test_plain_detail_token_retains_select_order_and_limit_but_starts_at_first_page(self):
        initial = {
            "dataset": "system_users",
            "select": ["displayName", "role"],
            "orderBy": [{"field": "displayName", "direction": "asc"}],
            "limit": 9,
            "offset": 9,
        }
        token = self.save(initial)
        follow = self.change(token, {"active": False}, "只看停用的")
        self.assertEqual(
            follow[0], {k: v for k, v in initial.items() if k != "offset"} | {"filters": [condition("active", False)]}
        )
        follow = self.change(token, {"active": False}, "只看停用的，给我显示姓名。")
        self.assertEqual(follow[0]["select"], ["displayName"])
        with self.assertRaisesRegex(QueryError, "不一致"):
            self.change(token, {"active": True}, "只看停用的")
        with self.assertRaisesRegex(QueryError, "来源"):
            self.change(token, {"dataset": "feedback", "fields": ["module"]}, "换成模块")

    def test_summary_and_its_evidence_change_the_right_readout_and_the_authenticated_receipt_date(self):
        time = [condition("receiptDate", "2025-11-01", "gte"), condition("receiptDate", "2025-12-01", "lt")]
        base = {"dataset": "intake_receipts", "filters": time}
        metric = {"op": "sum", "field": "cardCount", "as": "cages"}
        token = self.save({**base, "select": ["receiptDate", "cardCount"]}, {**base, "metrics": [metric]})
        result = self.change(token, {"period": {"text": "24日", "startDate": "2026-12-24"}}, "只看24日呢？")
        self.assertEqual(
            result,
            [
                {
                    "dataset": "intake_receipts",
                    "metrics": [metric],
                    "filters": [condition("receiptDate", ["2025-11-24", "2025-11-24"], "during")],
                }
            ],
        )
        # The complete-plan path is subject to the same local date binding.
        wrong = {**base, "filters": [condition("receiptDate", "2026-12-24")], "metrics": [metric]}
        self.assertEqual(self.resume(token, wrong, "只看24日呢？"), result[0])
        no_month = self.save({"dataset": "intake_receipts", "filters": [condition("receiptDate", "2025-01-01", "gte")]})
        with self.assertRaisesRegex(FollowUpClarification, "月份"):
            self.change(no_month, {"period": {"startDate": "2025-01-24"}}, "只看24日呢？")
        with self.assertRaisesRegex(QueryError, "月份"):
            self.resume(no_month, wrong, "只看24日呢？")

    def test_detail_month_and_relative_dates_bind_to_previous_event_in_aggregate_or_relation(self):
        token = self.save({"dataset": "quantity_sheets", "select": ["roomName", "month"]})
        result = self.change(token, {"period": {"text": "11月"}}, "只看11月登记的呢？")
        self.assertEqual(result[0]["filters"], [condition("month", "2026-11")])
        nested = {"relation": "receipts", "filters": [condition("receiptDate", "2026-11-24")]}
        token = self.save({"dataset": "intake_batches", "whereRelated": [nested]})
        result = self.change(token, {"period": {"text": "下周"}}, "那下周呢？")
        self.assertEqual(
            result[0]["whereRelated"],
            [{"relation": "receipts", "filters": [condition("receiptDate", ["2026-12-07", "2026-12-13"], "during")]}],
        )
        initial = {"dataset": "intake_receipts", "select": ["receiptDate", "plannedMoveInDate"]}
        token = remember_scope(ACTOR, [initial], question="实际到货的日期有哪些？", database_path=self.db)
        result = self.change(token, {"period": {"text": "下周"}}, "那下周呢？")
        self.assertEqual(result[0]["filters"], [condition("receiptDate", ["2026-12-07", "2026-12-13"], "during")])
        self.assertNotIn("_eventField", result[0])

    def test_explicit_status_change_can_also_switch_date_and_replace_projection(self):
        order = {"field": "plannedMoveInDate", "direction": "asc"}
        token = self.save({"dataset": "placement_tasks", "select": ["plannedMoveInDate"], "orderBy": [order]})
        result = self.change(token, {"status": "moved"}, "哪些已经入房，实际是哪天？")
        self.assertEqual(
            result,
            [
                {
                    "dataset": "placement_tasks",
                    "select": ["actualMoveInDate"],
                    "filters": [condition("status", "active")],
                }
            ],
        )
        token = self.save({"dataset": "quarantine_batches", "select": ["batchNo"]})
        result = self.change(token, {"completed": True}, "只留整批完成的")
        self.assertEqual(
            result,
            [{"dataset": "quarantine_batches", "select": ["batchNo"], "filters": [condition("completed", True)]}],
        )
        token = self.save({"dataset": "system_users", "groupBy": ["active"], "metrics": [{"op": "count", "as": "n"}]})
        result = self.change(
            token, {"filters": [condition("active", False)], "fields": ["displayName"]}, "只留停用的，显示姓名"
        )
        self.assertEqual(
            result, [{"dataset": "system_users", "select": ["displayName"], "filters": [condition("active", False)]}]
        )

    def test_compact_follow_up_keeps_independent_scopes_separate(self):
        token = self.save(
            {"dataset": "rooms", "filters": [condition("id", "a")]},
            {"dataset": "rooms", "filters": [condition("id", "b")]},
        )
        with self.assertRaisesRegex(FollowUpClarification, "哪一组"):
            self.change(token, {"fields": ["name"]}, "各自叫什么名字")
        token = self.save({"dataset": "system_users", "select": ["displayName"]}, room="a")
        with self.assertRaisesRegex(QueryError, "饲养间已变化"):
            self.change(token, {"active": False}, "只看已停用的")


class GenericAskScopeTests(unittest.TestCase):
    def setUp(self):
        from tests.assistant_acceptance_corpus import ADMIN, create_database

        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.actor = ADMIN
        self.db = Path(root.name) / "scope-ask.sqlite"
        create_database(self.db)

    def seed_turn(self, query):
        with (
            patch.object(conversation, "_plan", return_value={"queries": [query]}),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            return conversation.ask(self.actor, {"question": "看看当前选定范围的明细"}, database_path=self.db)[
                "dialogue"
            ]

    def test_contradictory_compact_continuation_and_its_repair_stay_within_the_original_role(self):
        original = {"dataset": "system_users", "select": ["role"], "filters": [condition("role", "admin")]}
        dialogue = self.seed_turn(original)
        correction = {
            "queries": [{"dataset": "system_users", "select": ["role"], "filters": [condition("active", True)]}]
        }
        for change, calls in [({"active": True}, 1), ({"unknownField": True}, 2)]:
            with (
                self.subTest(change=change),
                patch.object(
                    conversation, "_plan", side_effect=[{"followUp": change, "continuesPrevious": False}, correction]
                ) as planner,
                patch.object(conversation, "_review", return_value={"status": "ok"}),
            ):
                answer = conversation.ask(
                    self.actor, {"question": "只看已启用的。", "dialogue": dialogue}, database_path=self.db
                )
                self.assertEqual(planner.call_count, calls)
                self.assertEqual(answer["results"][0]["rows"], [{"role": "admin"}])

    def test_colloquial_refinements_keep_admin_filter_when_model_omits_continuation(self):
        first = {"dataset": "system_users", "select": ["role"], "filters": [condition("role", "admin")]}
        dialogue = self.seed_turn(first)
        change = {"dataset": "system_users", "select": ["role"], "filters": [condition("active", True)]}
        with (
            patch.object(conversation, "_plan", return_value={"queries": [change]}),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            for question in ("只查启用的", "改成只看启用的", "还是这个范围，只看启用的"):
                with self.subTest(question=question):
                    reply = conversation.ask(
                        self.actor, {"question": question, "dialogue": dialogue}, database_path=self.db
                    )
                    self.assertEqual(reply["dialogue"]["transition"], "refine")
                    self.assertEqual(reply["results"][0]["rows"], [{"role": "admin"}])

    def test_regrouping_only_changes_presentation_and_can_explicitly_replace_a_named_status(self):
        original = {"dataset": "placement_tasks", "select": ["status"], "filters": [condition("status", "pending")]}
        dialogue = self.seed_turn(original)
        grouped = {"dataset": "placement_tasks", "groupBy": ["status"], "metrics": [{"op": "count", "as": "n"}]}
        for question, condition_value, expected in [
            ("按状态分组呢", condition("status", "cancelled", "ne"), {"status": "pending", "n": 2}),
            ("只看已经入房的，按状态分组呢", condition("status", "active"), {"status": "active", "n": 1}),
        ]:
            with (
                self.subTest(question=question),
                patch.object(
                    conversation,
                    "_plan",
                    return_value={"queries": [{**grouped, "filters": [condition_value]}], "continuesPrevious": True},
                ),
                patch.object(conversation, "_review", return_value={"status": "ok"}),
            ):
                answer = conversation.ask(
                    self.actor, {"question": question, "dialogue": dialogue}, database_path=self.db
                )
                self.assertEqual(answer["results"][0]["rows"], [expected])

    def test_malformed_follow_up_replans_once_and_expired_scope_cannot_be_retried_as_global(self):
        dialogue = self.seed_turn({"dataset": "rooms", "select": ["name"]})
        malformed = {"followUp": {"filters": [{"field": {}, "op": "eq", "value": "ignored"}]}}
        body = {"question": "只看名字呢？", "dialogue": dialogue}
        with (
            patch.object(conversation, "_plan", return_value=malformed) as planner,
            patch.object(conversation, "run_queries") as run,
        ):
            reply = conversation.ask(self.actor, body, database_path=self.db)
            self.assertEqual(planner.call_count, 2)
            self.assertEqual(reply["results"], [])
            run.assert_not_called()
        with (
            patch.object(paging, "monotonic", return_value=10**12),
            patch.object(
                conversation, "_plan", return_value={"followUp": {"fields": ["name"]}, "continuesPrevious": False}
            ) as planner,
            patch.object(conversation, "run_queries") as run,
            self.assertRaises(paging.PageExpired),
        ):
            conversation.ask(self.actor, body, database_path=self.db)
        self.assertEqual(planner.call_count, 1)
        run.assert_not_called()

    def test_tied_records_survive_refinement_and_clear_only_on_explicit_request(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for suffix, stamp in (
                ("a", "2026-12-01T08:00:00+08:00"),
                ("b", "2026-12-01T00:00:00Z"),
                ("c", "2026-12-01T01:00:00Z"),
            ):
                conn.execute(
                    "INSERT INTO quarantine_batches (id, payload, updated_at) VALUES (?,?,?)",
                    ("tz-" + suffix, json.dumps({"batchNo": "TZ-" + suffix, "completedAt": stamp}), stamp),
                )
        query = {
            "dataset": "quarantine_batches",
            "select": ["batchNo"],
            "filters": [
                condition("batchNo", "TZ-", "contains"),
                condition("completedAt", ["2026-12-01", None], "during"),
            ],
            "extreme": {"field": "completedAt", "op": "min"},
        }
        dialogue = self.seed_turn(query)
        for text, expected in (
            ("其中的批号呢？", ["TZ-a", "TZ-b"]),
            ("换成最晚的呢？", ["TZ-c"]),
            ("改看全部记录。", ["TZ-a", "TZ-b", "TZ-c"]),
        ):
            with (
                self.subTest(text=text),
                patch.object(
                    conversation,
                    "_plan",
                    return_value={
                        "queries": [{"dataset": "quarantine_batches", "select": ["batchNo"]}],
                        "continuesPrevious": True,
                    },
                ),
                patch.object(conversation, "_review", return_value={"status": "ok"}),
            ):
                answer = conversation.ask(self.actor, {"question": text, "dialogue": dialogue}, database_path=self.db)
                self.assertEqual([r["batchNo"] for r in answer["results"][0]["rows"]], expected)
        with (
            patch.object(
                conversation,
                "_plan",
                return_value={
                    "queries": [{"dataset": "quarantine_batches", "metrics": [{"op": "count", "as": "n"}]}],
                    "continuesPrevious": True,
                },
            ),
            patch.object(conversation, "run_queries") as run,
        ):
            answer = conversation.ask(
                self.actor, {"question": "其中有几条？", "dialogue": dialogue}, database_path=self.db
            )
            self.assertIn("并列", answer["clarification"]["title"])
            run.assert_not_called()
        with patch.object(conversation, "_plan", return_value={"followUp": {"period": {"text": "3日"}}}):
            answer = conversation.ask(
                self.actor, {"question": "只看3日呢？", "dialogue": dialogue}, database_path=self.db
            )
            self.assertIn("月份", answer["clarification"]["title"])

    def test_in_turn_calendar_correction_reaches_authorized_ask_as_a_single_period(self):
        current = date(2026, 12, 3)
        question = "请列一下批号 R-11 这批11月接收的实际到货日期，不对，改看12月。"

        def planned(catalog, phrasing, *args):
            self.assertIn("批号 R-11", phrasing)
            self.assertIn("实际到货日期", phrasing)
            self.assertNotIn("11月", phrasing)
            self.assertEqual([p["text"] for p in args[-1]["calendarPeriods"]], ["12月"])
            return {
                "queries": [
                    {
                        "dataset": "intake_receipts",
                        "select": ["receiptDate"],
                        "filters": [
                            condition("batch.batchNo", "R-11"),
                            condition("receiptDate", ["2026-12-01", "2026-12-31"], "during"),
                        ],
                    }
                ]
            }

        with (
            patch.object(conversation, "business_today", return_value=current),
            patch.object(conversation, "_plan", side_effect=planned),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            result = conversation.ask(self.actor, {"question": question}, database_path=self.db)
        self.assertEqual(result["results"][0]["rows"], [{"receiptDate": "2026-12-01"}])
        self.assertIn("2026-12-01", result["answer"])

    def test_in_turn_corrections_preserve_independent_dates_and_rejected_scope(self):
        today = date(2026, 12, 3)
        examples = (
            ("列出2024年8月登记的部门，改看9月。", "列出2024年9月登记的部门。"),
            (
                "生物岛3月24日登记的单据有哪些？改成只看4月的单号和金额。",
                "生物岛4月登记的单据有哪些。只看该期间的单号和金额。",
            ),
            ("请查2025年4月8日登记的单子。改成仅查5月", "请查2025年5月登记的单子"),
            ("查3月11日，不，改成15号的明细", "查2026-03-15的明细"),
            ("不是上周，而是本周的生物岛检疫记录", "本周的生物岛检疫记录"),
            ("查上月提交的，今年6月，不对，是7月完成的事项", "查上月提交的，2026年7月完成的事项"),
            ("先看前天，改查昨天，哦不，是今天", "先看今天"),
            ("上月的登记人名单，刚才口误，其实想查本月", "本月的登记人名单"),
            ("先查六月的房间，打错了，改查七月", "先查七月的房间"),
            ("改查本月登记的任务", "改查本月登记的任务"),
            ("上周采样、本周检测，各有多少？", "上周采样、本周检测，各有多少？"),
            ("上月登记，改查本月入房的任务", "上月登记，改查本月入房的任务"),
            ("查预约日期从9月 改到10月的记录", "查预约日期从9月 改到10月的记录"),
        )
        for question, expected in examples:
            with self.subTest(question=question):
                self.assertEqual(corrected_calendar_question(question, today), expected)

    def test_local_group_dimension_preserves_the_saved_authorized_measure_and_filters(self):
        datasets = (
            (
                "feedback",
                [{"op": "count", "as": "n"}],
                [],
                "分模块列一下各有几条？",
                "module",
                {"reports": 2, "help": 1},
            ),
            (
                "technical_service_sheets",
                [{"op": "sum", "field": "amount", "as": "n"}],
                [condition("facility", "bioisland")],
                "按设施比较一下呢？",
                "facility",
                {"bioisland": 18.25},
            ),
            ("quantity_sheets", [{"op": "count", "as": "n"}], [], "按项目负责人分别统计呢？", "pi", {"周辛": 2}),
        )
        for ds, metrics, filters, question, group, totals in datasets:
            with self.subTest(dataset=ds):
                dialogue = self.seed_turn({"dataset": ds, "metrics": metrics, "filters": filters})
                with (
                    patch.object(
                        conversation, "_plan", side_effect=AssertionError("deterministic dimension called model")
                    ),
                    patch.object(
                        conversation, "_review", side_effect=AssertionError("verified grouping called reviewer")
                    ),
                ):
                    answer = conversation.ask(
                        self.actor, {"question": question, "dialogue": dialogue}, database_path=self.db
                    )
                self.assertEqual({row[group]: row["n"] for row in answer["results"][0]["rows"]}, totals)

    def test_group_fallback_for_ambiguous_multiple_or_mismatched_units(self):
        from server_app.domains.assistant_query.query_refinement import local_group_follow_up

        count = {"op": "count", "as": "n"}
        total = {"op": "sum", "field": "amount", "as": "cost"}
        sum_query = {"dataset": "technical_service_sheets", "metrics": [total]}
        for question, scopes in (
            ("按设施各有几条？", [sum_query]),
            ("按设施比较一下呢？", [{**sum_query, "metrics": [count, total]}]),
            ("按负责人分别统计呢？", [{"dataset": "quantity_sheets", "metrics": [count]}]),
            ("按设施统计，只要11月的呢？", [sum_query]),
            ("按项目负责人分别统计呢？", [{"dataset": "quantity_sheets", "select": ["pi"]}]),
            ("按设施比较呢？", [sum_query, {"dataset": "feedback", "metrics": [count]}]),
        ):
            with self.subTest(question=question, scopes=scopes):
                token = remember_scope(self.actor, scopes, database_path=self.db)
                self.assertIsNone(
                    local_group_follow_up(self.actor, {"queryToken": token}, question, database_path=self.db)
                )
