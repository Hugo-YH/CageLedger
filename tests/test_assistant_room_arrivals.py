import json
import sqlite3
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query import conversation, paging, query, references
from server_app.domains.assistant_query.model import QueryError
from server_app.domains.assistant_query.room_arrivals import room_arrival_answer
from server_app.domains.state.entity_rules import empty_state
from server_app.domains.state.persistence import write_normalized_state
from server_app.persistence.bootstrap import initialize_schema
from server_app.repositories.entities import upsert_intake_batch

ACTOR = {"id": "admin", "role": "admin", "active": True}
TODAY = date(2026, 12, 2)
Q = "8103这周会到多少动物"


class AssistantRoomArrivalsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "assistant.sqlite"
        self.conn = sqlite3.connect(self.db)
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        with patch("server_app.persistence.bootstrap.ensure_seed_images"):
            initialize_schema(self.conn)
        self.conn.execute("UPDATE users SET id=? WHERE role='admin'", (ACTOR["id"],))
        state = empty_state()
        state["rooms"] = [
            {"id": "one", "name": "8103"},
            {"id": "two", "name": "8105"},
        ]
        write_normalized_state(self.conn, state, "2026-12-02")
        self.conn.commit()

    def batch(self, key, receipts=(), **overrides):
        item = {
            "id": key,
            "batchNo": key,
            "roomName": "8103",
            "status": "received",
            "species": "mouse",
            "intakeDate": "2026-11-24",
            "quantity": 997,
            "finalCardCount": 909,
            "receipts": [{"id": rid, "actualReceiptDate": day, "cardCount": count} for rid, day, count in receipts],
            "updatedAt": "v1",
            **overrides,
        }
        upsert_intake_batch(self.conn, item)
        self.conn.commit()

    def register(self, key, lines, version="v1"):
        quantities = [{"receiptId": rid, "quantity": n} for rid, n in lines]
        self.conn.execute(
            "INSERT INTO reception_registrations VALUES (?,?,?,?,?,?)",
            (key, key, "2026-12-01", version, sum(n for _, n in lines), json.dumps({"lines": quantities})),
        )
        self.conn.commit()

    def task(self, key, batch, receipt, room, *, status="pending", actual="", planned="2026-11-30"):
        self.conn.execute(
            """
            INSERT INTO placement_tasks(id,source_batch_id,source_receipt_id,target_room_id,planned_move_in_date,
              status,actual_move_in_date,payload) VALUES(?,?,?,?,?,?,?,?)
        """,
            (key, batch, receipt, room, planned, status, actual, json.dumps({"animalCount": 998})),
        )
        self.conn.commit()

    def reply(self, question=Q, **kw):
        return room_arrival_answer(ACTOR, question, TODAY, database_path=self.db, **kw)

    def test_cross_month_actual_receipts_partial_batch_and_no_estimates(self):
        self.batch(
            "split",
            [("sun", "2026-11-22", 7), ("mon", "2026-11-23", 2), ("next", "2026-11-30", 4)],
            status="printed",
            intakeDate="2026-12-01",
        )
        self.register("split", [("sun", 70), ("mon", 8), ("next", 40)])
        self.batch("bulk", [("x", "2026-11-29", None)])
        self.batch("direct", [("d", "2026-11-26", 6)], intakePurpose="direct_sampling")
        self.batch("legacy")
        self.batch("otherRoom", [("o", "2026-11-25", 12)], roomName="8105")
        self.batch("booked", status="printed")
        result = self.reply()
        self.assertEqual(result["arrivalContext"]["weekStart"], "2026-11-30")
        self.assertEqual(result["evidence"]["completeness"], "partial")
        self.assertIn("2 笼、8 只", result["answer"])
        self.assertIn("实际接收日期", str(result["evidence"]["missing"]))
        self.assertEqual(
            [(r["batch"], r["cages"], r["animals"]) for r in result["results"][0]["rows"]],
            [("bulk", None, None), ("split", 2, 8)],
        )
        self.assertNotIn("997", result["answer"])
        self.assertNotIn("909", result["answer"])

    def test_reassignment_no_fanout_and_distinct_actual_pending_views(self):
        self.batch("split", [("r", "2026-11-28", 3)])
        self.register("split", [("r", 9)])
        self.task("a", "split", "r", "one")
        self.task("b", "split", "r", "two", status="active", actual="2026-12-02")
        self.task("c", "split", "r", "one", status="reserved")
        self.batch("earlier", [("r", "2026-10-20", 1)])
        self.register("earlier", [("r", 3)])
        self.task("early", "earlier", "r", "one", status="active", actual="2026-11-30", planned="2026-10-26")
        all_reply = self.reply()
        self.assertIn("2 笼", all_reply["answer"])
        self.assertIn("只数总计待核实", all_reply["answer"])
        self.assertNotIn("9 只", all_reply["answer"])
        ctx = all_reply["arrivalContext"]
        remaining = self.reply("还有多少没到？", arrival_context=ctx)
        self.assertEqual(remaining["arrivalContext"]["mode"], "remaining")
        self.assertEqual(remaining["results"][0]["rows"][0]["cages"], 2)
        moved = self.reply("实际入房多少？", arrival_context=ctx)
        self.assertEqual(moved["arrivalContext"]["mode"], "moved")
        self.assertIn("1 笼、3 只", moved["answer"])
        self.assertNotIn("998", str((remaining, moved)))

    def test_suggested_counts_stale_registrations_and_zero(self):
        self.batch("stale", [("r1", "2026-11-28", 1)])
        self.register("stale", [("r1", 7)], version="v0")
        self.task("a", "stale", "r1", "one")
        self.batch("zero", [("r2", "2026-11-24", 2)])
        self.register("zero", [(None, 0)])
        result = self.reply()
        rows = {row["batch"]: row for row in result["results"][0]["rows"]}
        self.assertIsNone(rows["stale"]["animals"])
        self.assertEqual(rows["zero"]["animals"], 0)
        self.assertIn("3 笼、0 只", result["answer"])

    def test_scope_and_filters_continue_without_changing_topics(self):
        self.batch("m", [("r1", "2026-11-28", 1)])
        self.batch("r", [("r2", "2026-11-28", 2)], species="rabbit")
        context = self.reply()["arrivalContext"]
        rabbits = self.reply("只看兔子呢", arrival_context=context)
        self.assertEqual(rabbits["arrivalContext"]["species"], "rabbit")
        self.assertIn("2 笼", rabbits["answer"])
        rows = self.reply("有哪些批次？", arrival_context=rabbits["arrivalContext"])
        self.assertEqual(rows["evidence"]["detailMode"], "expanded")
        other = self.reply("那8105呢？", arrival_context=context)
        self.assertEqual(other["arrivalContext"]["roomId"], "two")
        self.assertEqual(other["evidence"]["completeness"], "empty")
        later = self.reply("下周呢？", arrival_context=context)
        self.assertEqual(later["arrivalContext"]["weekStart"], "2026-12-07")
        self.assertIsNone(self.reply("张三的饲养费呢？", arrival_context=context))
        self.assertIsNone(self.reply("今天天气如何？", arrival_context=context))

    def test_page_conflicts_and_nonunique_legacy_room(self):
        conflict = self.reply(room_id="two")
        self.assertIn("clarification", conflict)
        self.assertTrue(conflict["followUps"][0]["clearRoom"])
        self.conn.execute(
            "INSERT INTO rooms(id,name,payload) VALUES(?,?,?)", ("three", "8103", '{"facility":"bioisland"}')
        )
        self.conn.commit()
        self.batch("unmapped", [("old", "2026-11-23", 15)])
        ambiguous = self.reply()
        self.assertIn("clarification", ambiguous)
        self.assertEqual(len(ambiguous["followUps"]), 2)
        selected = self.reply("生物岛", arrival_context=ambiguous["arrivalContext"])
        self.assertEqual(selected["arrivalContext"]["roomId"], "three")
        self.assertFalse(selected["results"])

    def test_validation_and_permission(self):
        with self.assertRaises(QueryError):
            self.reply(arrival_context={"weekStart": "2026-12-01", "roomId": "one"})
        with self.assertRaises(QueryError):
            self.reply(intent={"kind": "room_arrivals", "roomText": "9999"})
        self.conn.execute("UPDATE users SET active=0 WHERE id=?", (ACTOR["id"],))
        self.conn.commit()
        with self.assertRaises(PermissionError):
            self.reply()

    def test_duplicate_card_copies_are_counted_once_or_left_unattributed(self):
        self.batch("duplicate", [("r1", "2026-11-24", 1)])
        self.register("duplicate", [("r1", 5)])
        self.task("a", "duplicate", "r1", "one")
        self.task("b", "duplicate", "r1", "one")
        self.conn.execute("UPDATE placement_tasks SET payload=?", ('{"cardSequence":1}',))
        self.conn.commit()
        self.assertIn("1 笼、5 只", self.reply()["answer"])
        self.conn.execute("UPDATE placement_tasks SET target_room_id='two' WHERE id='b'")
        self.conn.commit()
        conflict = self.reply()
        self.assertEqual(conflict["evidence"]["completeness"], "unknown")
        self.assertIn("笼卡归属", str(conflict["evidence"]["missing"]))
        self.assertNotIn("5 只", conflict["answer"])

    def test_corrupt_duplicate_receipt_ids_and_nonarrival_topics(self):
        self.batch("duplicate", [("r1", "2026-11-24", 2), ("r1", "2026-11-25", 2)])
        result = self.reply()
        self.assertFalse(result["results"])
        self.assertIn("接收明细标识", str(result["evidence"]["missing"]))
        for question in ("本月会到期的伦理有哪些", "8103这周检疫报告会到吗", "今天有多少待进驻动物？"):
            self.assertIsNone(self.reply(question))
        missing = self.reply("那9999呢？", arrival_context={"weekStart": "2026-11-30", "roomId": "one"})
        self.assertIn("clarification", missing)
        self.assertNotIn("roomId", missing["arrivalContext"])

    def test_restricted_room_read_checks_client_context_again(self):
        self.conn.execute("""INSERT INTO users(id, username, display_name, password_hash, role, room_ids,
                  active, created_at, updated_at) VALUES('restricted','restricted','restricted','test',
                  'room_admin','["one"]',1,'','')""")
        policy = {"enabled": True, "accessMode": "all_users", "allowedUserIds": [], "allowAllData": False}
        self.conn.execute(
            "INSERT INTO assistant_settings(id,settings_json,updated_at) VALUES('default',?,?)",
            (json.dumps(policy), "2026-12-01T00:00:00+00:00"),
        )
        self.conn.commit()
        self.batch("private", [("r", "2026-11-24", 70)], roomName="8105")
        result = room_arrival_answer(
            {"id": "restricted", "active": True, "role": "room_admin"},
            "有哪些批次？",
            TODAY,
            arrival_context={"weekStart": "2026-11-30", "roomId": "two"},
            database_path=self.db,
        )
        self.assertIn("clarification", result)
        self.assertNotIn("private", str(result))
        self.assertNotIn("70", str(result))

    def test_page_offsets_next_previous_expiry_and_purpose(self):
        for n in range(52):
            self.batch(f"batch-{n:02}", [("r", "2026-11-27", 1)])
        self.batch("out-of-week", [("r", "2026-12-01", 9)])
        self.batch("out-of-room", [("r", "2026-11-27", 9)], roomName="8105")
        reply = self.reply()
        first = reply["results"][0]
        self.assertIn("52 笼", reply["answer"])
        self.assertEqual(reply["results"][1]["rows"], [{"batches": 52, "cages": 52, "animals": None}])
        self.assertEqual(reply["evidence"]["items"][0]["resultIndexes"], [1, 0])
        self.assertEqual((len(first["rows"]), first["nextOffset"]), (20, 20))
        token = first["page"]["token"]
        with patch.object(conversation, "business_today", return_value=TODAY):
            mobile = conversation.ask(ACTOR, {"question": Q, "pageSize": 10}, database_path=self.db)
        mobile_first, mobile_totals = mobile["results"]
        self.assertEqual(mobile_totals["rows"], reply["results"][1]["rows"])
        self.assertEqual((len(mobile_first["rows"]), mobile_first["nextOffset"]), (10, 10))
        mobile_second = query.query_page(
            ACTOR, {"token": mobile_first["page"]["token"], "offset": 10}, database_path=self.db
        )
        self.assertEqual(mobile_first["targets"] + mobile_second["targets"], first["targets"])

        def page(offset):
            return query.query_page(ACTOR, {"token": token, "offset": offset}, database_path=self.db)

        second = page(20)
        self.assertEqual((len(second["rows"]), second["nextOffset"]), (20, 40))
        self.assertEqual(second["targets"][0], {"view": "reception-list", "batchId": "batch-20"})
        self.assertEqual(second["page"]["previousOffset"], 0)
        last = page(40)
        self.assertEqual(last["page"]["previousOffset"], 20)
        self.assertIsNone(last["nextOffset"])
        self.assertEqual(
            [r["batch"] for part in (first, second, last) for r in part["rows"]],
            [f"batch-{n:02}" for n in range(52)],
        )
        self.assertEqual(page(0)["rows"], first["rows"])
        for offset in (-1, 2, 100):
            with self.assertRaises(QueryError):
                page(offset)
        with self.assertRaises(QueryError):
            references.read_focus(ACTOR, None, {"token": token}, self.db)
        with query.authorized_snapshot(ACTOR, database_path=self.db) as (_, _, access):
            with self.assertRaises(QueryError):
                paging.read_reference(token, access, dialogue_scope=True)
        self.conn.execute("DELETE FROM rooms WHERE id='one'")
        self.conn.commit()
        with self.assertRaisesRegex(QueryError, "原查询的饲养间不可用"):
            page(20)
        with patch.object(paging, "monotonic", return_value=float("inf")), self.assertRaises(paging.PageExpired):
            page(20)

    def test_missing_versions_and_malformed_registration_lines(self):
        self.batch("blank", [("r", "2026-11-27", 1)], updatedAt="")
        self.register("blank", [("r", 80)], version="")
        self.batch("invalid", [("r", "2026-11-27", 1)])
        self.register("invalid", [("r", 80)])
        lines = [{"id": "dupe", "receiptId": "r", "quantity": 80}] * 2 + [{"receiptId": ["r"], "quantity": 4}]
        self.conn.execute(
            "UPDATE reception_registrations SET payload=? WHERE batch_id='invalid'", (json.dumps({"lines": lines}),)
        )
        self.conn.commit()
        reply = self.reply()
        self.assertEqual(reply["evidence"]["completeness"], "partial")
        self.assertTrue(all(row["animals"] is None for row in reply["results"][0]["rows"]))
