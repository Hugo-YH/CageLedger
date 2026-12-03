import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query import paging
from server_app.domains.assistant_query.dialogue import planner_dialogue, read_dialogue, with_dialogue
from server_app.domains.assistant_query.grounding import ground_question
from server_app.domains.assistant_query.model import QueryError
from server_app.domains.assistant_query.query import authorized_snapshot, query_page
from server_app.domains.assistant_query.query_continuity import continue_queries, remember_scope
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
        self.assertIsNone(self.save({"dataset": "rooms", "select": ["name"]}))
