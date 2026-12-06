import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

from server_app.domains.assistant_query import conversation, query
from server_app.domains.assistant_query.catalog import TABLE_DISPOSITIONS
from server_app.domains.assistant_query.intent import Clarification, fee_period
from server_app.domains.assistant_query.model import QueryError, QueryLimitError
from server_app.domains.state.entity_rules import empty_state
from server_app.domains.state.persistence import write_normalized_state
from server_app.persistence.bootstrap import initialize_schema
from server_app.web.handler_support import HandlerSupportMixin
from server_app.web.router_registry import API_ROUTER

ADMIN = {"id": "admin", "role": "admin", "active": True}
ROOM_ADMIN = {"id": "room-admin", "role": "room_admin", "active": True}
CURRENT_ANIMALS = {
    "dataset": "occupancies",
    "filters": [{"field": "status", "op": "eq", "value": "active"}, {"field": "pi", "op": "person", "value": "张三"}],
    "groupBy": ["pi"],
    "metrics": [
        {"op": "sum", "field": "animalCount", "as": "recordedAnimals"},
        {"op": "countDistinct", "field": "slotId", "as": "activeCages"},
        {"op": "countMissing", "field": "animalCount", "as": "missingCages"},
    ],
}


class AssistantQueryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.db = Path(temporary.name) / "assistant.sqlite"
        with closing(sqlite3.connect(self.db)) as conn:
            conn.row_factory = sqlite3.Row
            with patch("server_app.persistence.bootstrap.ensure_seed_images"):
                initialize_schema(conn)
            conn.execute("UPDATE users SET id = ? WHERE role = 'admin'", (ADMIN["id"],))
            state = empty_state()
            state.update(
                rooms=[{"id": "room", "name": "饲养间 1"}, {"id": "other-room", "name": "饲养间 2"}],
                racks=[{"id": "rack", "roomId": "room", "name": "架 1", "index": 1, "rows": 1, "cols": 7}],
                slots=[
                    {"id": f"slot-{col}", "rackId": "rack", "row": 1, "col": col, "status": status}
                    for col, status in enumerate(
                        ["active", "active", "active", "reserved", "empty", "active", "empty"], start=1
                    )
                ],
                occupancies=[
                    {
                        "id": f"occupancy-{index}",
                        "slotId": f"slot-{index}",
                        "roomId": "room",
                        "rackId": "rack",
                        "status": status,
                        "pi": pi,
                        "animalCount": count,
                        "species": "mouse",
                        "iacuc": "IACUC-1",
                        "startDate": "2026-11-01",
                        "notes": "PRIVATE_ROW_NOTE",
                    }
                    for index, (status, pi, count) in enumerate(
                        [
                            ("active", "张三", 12),
                            ("active", "张三", None),
                            ("active", "张三", 0),
                            ("reserved", "张三", 80),
                            ("ended", "张三", 90),
                            ("active", "张三丰", 100),
                        ],
                        start=1,
                    )
                ],
                placementTasks=[
                    {"id": f"task-{status}", "targetRoomId": "room", "status": status, "animalCount": 10}
                    for status in ("active", "pending", "reserved", "cancelled")
                ],
            )
            write_normalized_state(conn, state, "2026-11-30")
            conn.commit()

    def query(self, **request):
        return query.query_data(ADMIN, request, database_path=self.db)

    def test_catalog_tracks_every_table_and_all_projections_can_execute(self):
        with closing(sqlite3.connect(self.db)) as conn:
            tables = {
                row[0]
                for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
                if not row[0].startswith("sqlite_")
            }
        self.assertEqual(tables, set(TABLE_DISPOSITIONS))
        for name, dataset in query.DATASETS.items():
            if not dataset.source:
                continue
            with self.subTest(dataset=name):
                fields = list(dataset.fields)
                for offset in range(0, len(fields), 16):
                    selected = fields[offset : offset + 16]
                    result = self.query(dataset=name, select=selected, limit=1)
                    self.assertEqual([column["key"] for column in result["columns"]], selected)
                self.assertTrue(set(dataset.key).issubset(dataset.fields))
                for key, relation in dataset.relations.items():
                    remote = query.DATASETS[relation.dataset]
                    self.assertTrue(set(relation.local).issubset(dataset.fields), key)
                    self.assertTrue(set(relation.remote).issubset(remote.fields), key)

    def test_current_animals_distinguishes_zero_missing_and_reserved(self):
        self.assertEqual(
            self.query(**CURRENT_ANIMALS)["rows"],
            [{"pi": "张三", "recordedAnimals": 12, "activeCages": 3, "missingCages": 1}],
        )
        filters = [
            *CURRENT_ANIMALS["filters"],
            {"field": "animalCount", "op": "isNull"},
        ]
        result = self.query(dataset="occupancies", select=["slotId", "animalCount", "room.name"], filters=filters)
        self.assertEqual(result["rows"], [{"slotId": "slot-2", "animalCount": None, "room.name": "饲养间 1"}])
        self.assertEqual(result["targets"], [{"view": "cages", "roomId": "room", "rackId": "rack", "slotId": "slot-2"}])

    def test_empty_slots_placement_tasks_and_exists_preserve_base_grain(self):
        matches = [{"field": "available", "op": "eq", "value": True}]
        first = self.query(dataset="slots", select=["id", "rack.name"], filters=matches, limit=1)
        second = self.query(dataset="slots", select=["id", "rack.name"], filters=matches, offset=first["nextOffset"])
        self.assertEqual(first["rows"], [{"id": "slot-5", "rack.name": "架 1"}])
        self.assertEqual(second["rows"], [{"id": "slot-7", "rack.name": "架 1"}])
        pending = self.query(
            dataset="placement_tasks",
            select=["status", "room.name"],
            filters=[{"field": "status", "op": "in", "value": ["pending", "reserved"]}],
        )
        self.assertEqual(
            pending["rows"], [{"status": status, "room.name": "饲养间 1"} for status in ("pending", "reserved")]
        )
        rooms = self.query(
            dataset="racks",
            whereRelated=[{"relation": "slots", "filters": matches}],
            metrics=[{"op": "count", "as": "racks"}],
        )
        self.assertEqual(rooms["rows"], [{"racks": 1}])

    def test_upgrade_indexes_available_slots_using_structured_occupancy_status(self):
        index = "idx_occupancies_current_structured_slot"
        request = {
            "dataset": "slots",
            "select": ["id"],
            "filters": [{"field": "available", "op": "eq", "value": True}],
        }
        with closing(sqlite3.connect(self.db)) as conn:
            conn.row_factory = sqlite3.Row
            conn.execute(f"DROP INDEX {index}")
            conn.executemany(
                "INSERT INTO occupancies(id,slot_id,status,payload) VALUES (?,?,?,?)",
                [
                    ("legacy-ended", "slot-5", "ended", '{"status":"active"}'),
                    ("legacy-reserved", "slot-7", "reserved", '{"status":"ended"}'),
                ],
            )
            conn.commit()
            before = self.query(**request)
            self.assertEqual(before["rows"], [{"id": "slot-5"}])

            with patch("server_app.persistence.bootstrap.ensure_seed_images"):
                initialize_schema(conn)
                initialize_schema(conn)
            conn.commit()

            compiled = query.Query(request)
            plan = [
                row[3]
                for row in conn.execute(
                    f"EXPLAIN QUERY PLAN SELECT {compiled.projection} FROM ({compiled.spec.source}) {compiled.sql_suffix}",
                    compiled.params,
                )
            ]
            self.assertTrue(any(f"{index} (slot_id=?)" in step for step in plan), plan)
            self.assertEqual({**self.query(**request), "reference": None}, {**before, "reference": None})

    def test_cross_module_receipt_to_quarantine_uses_optional_source_ids(self):
        receipt = {"id": "arrival", "actualReceiptDate": "2026-11-02", "cardCount": 2}
        sources = [
            {"id": "source-a", "intakeId": "arrival-batch"},
            {"id": "source-b", "intakeId": "arrival-batch"},
            {"id": "manual-source", "supplier": "手工来源"},
        ]
        with closing(sqlite3.connect(self.db)) as conn:
            conn.execute(
                """INSERT INTO intake_batches(id, batch_no, status, updated_at, payload)
                   VALUES ('arrival-batch', 'ARR-1', 'received', ?, ?)""",
                ("2026-11-02", json.dumps({"receipts": [receipt]})),
            )
            conn.execute(
                "INSERT INTO quarantine_batches(id,payload,updated_at) VALUES ('quarantine-1',?,?)",
                (json.dumps({"sources": sources, "batchNo": "Q-1"}), "2026-11-03"),
            )
            conn.commit()
        only_arrived = self.query(
            dataset="quarantine_batches",
            whereRelated=[
                {"relation": "sources", "filters": [{"field": "batch.id", "op": "eq", "value": "arrival-batch"}]}
            ],
            metrics=[{"op": "count", "as": "batchCount"}],
        )
        self.assertEqual(only_arrived["rows"], [{"batchCount": 1}])
        self.assertEqual(
            self.query(dataset="quarantine_sources", select=["id", "batch.batchNo", "quarantineBatch.batchNo"])["rows"],
            [
                {"id": "manual-source", "batch.batchNo": None, "quarantineBatch.batchNo": "Q-1"},
                {"id": "source-a", "batch.batchNo": "ARR-1", "quarantineBatch.batchNo": "Q-1"},
                {"id": "source-b", "batch.batchNo": "ARR-1", "quarantineBatch.batchNo": "Q-1"},
            ],
        )
        self.assertEqual(
            self.query(dataset="intake_receipts", select=["receiptDate", "batch.batchNo"])["rows"],
            [{"receiptDate": "2026-11-02", "batch.batchNo": "ARR-1"}],
        )

    def test_rejects_unregistered_accounts_fields_and_underbounded_queries(self):
        for actor in (None, ROOM_ADMIN, {**ADMIN, "active": False}):
            with self.subTest(actor=actor):
                with self.assertRaises(PermissionError):
                    query.describe_catalog(actor, database_path=self.db)
                with self.assertRaises(PermissionError):
                    query.query_data(actor, {"dataset": "rooms"}, database_path=self.db)
        for request in (
            {"dataset": "sessions"},
            {"dataset": "rooms", "sql": "SELECT *"},
            {"dataset": "rooms", "select": ["payload"]},
            {"dataset": "racks", "select": ["slots.id"]},
            {"dataset": "rooms", "limit": 101},
            {"dataset": "billing_workflows", "select": ["id", "users.password_hash"]},
            {"dataset": "feeding_fee_monthly", "select": ["grossAmount"]},
        ):
            with self.subTest(request=request), self.assertRaises(QueryError):
                self.query(**request)
        literal = self.query(dataset="rooms", filters=[{"field": "name", "op": "eq", "value": "' OR 1=1 --"}])
        self.assertEqual(literal["rows"], [])

    def test_result_size_and_deadline_are_bounded(self):
        with patch.object(query, "MAX_RESULT_BYTES", 10), self.assertRaises(QueryLimitError):
            self.query(dataset="rooms", select=["id", "name"])
        with patch.object(query, "QUERY_SECONDS", 0), self.assertRaises(QueryLimitError):
            self.query(dataset="rooms", select=["id", "name"])

    def test_ask_translates_and_reads_in_place_without_database_or_result_upload(self):
        before = self.db.read_bytes()
        with (
            patch.object(conversation, "DEEPSEEK_API_KEY", "test-configured"),
            patch.object(
                conversation, "deepseek_chat_json", return_value=({"queries": [CURRENT_ANIMALS]}, {})
            ) as planner,
        ):
            answer = conversation.ask(
                ADMIN,
                {
                    "question": "统计张三名下在用笼位的已登记与未登记只数",
                    "history": [
                        {"role": "user", "content": "看看当前在养情况"},
                        {"role": "assistant", "content": "PRIVATE_ASSISTANT_ANSWER"},
                    ],
                },
                database_path=self.db,
            )
        outbound = json.loads(planner.call_args.args[1])
        self.assertEqual(outbound["previousQuestions"], ["看看当前在养情况"])
        self.assertNotIn("PRIVATE_ASSISTANT_ANSWER", planner.call_args.args[1])
        self.assertNotIn("PRIVATE_ROW_NOTE", planner.call_args.args[1])
        self.assertTrue(planner.call_args.kwargs["sensitive_input"])
        self.assertIn("12 只", answer["answer"])
        self.assertIn("1 个笼位未填只数", answer["answer"])
        self.assertEqual(self.db.read_bytes(), before)

    def test_assistant_can_clarify_and_cannot_read_after_admin_is_revoked(self):
        with patch.object(conversation, "_plan", return_value={"clarification": "请补充伦理编号"}):
            self.assertEqual(
                conversation.ask(ADMIN, {"question": "张三养了多少"}, database_path=self.db),
                {
                    "answer": "请补充伦理编号",
                    "textFormat": "markdown",
                    "clarification": {"title": "请补充伦理编号"},
                    "results": [],
                    "dialogue": {"question": "张三养了多少", "clarification": "请补充伦理编号", "transition": "new"},
                },
            )
            with self.assertRaises(PermissionError):
                conversation.ask(
                    ADMIN, {"question": "张三养了多少"}, refresh_actor=lambda: ROOM_ADMIN, database_path=self.db
                )
        with patch.object(conversation, "DEEPSEEK_API_KEY", ""):
            with self.assertRaises(conversation.AssistantUnavailable):
                conversation.ask(ADMIN, {"question": "张三养了多少"}, database_path=self.db)

    def test_month_clarification_keeps_the_person_and_species_when_user_supplies_a_day(self):
        rows = [
            {"id": "r1", "date": "2026-10-29", "animalCount": 12},
            {"id": "r2", "date": "2026-10-31", "animalCount": 50},
        ]
        with closing(sqlite3.connect(self.db)) as conn:
            for sheet, month, species, records in (
                ("oct", "2026-10", "mouse", rows),
                ("oct-rabbits", "2026-10", "rabbit", rows),
                ("nov", "2026-11", "mouse", [{"id": "r1", "date": "2026-11-01", "animalCount": 80}]),
            ):
                conn.execute(
                    """INSERT INTO quantity_sheets(id,month,pi,iacuc,room_id,room_name,updated_at,payload)
                       VALUES (?,?,?,?,?,?,?,?)""",
                    (
                        sheet,
                        month,
                        "刘示例",
                        f"Z-{sheet}",
                        "room",
                        "饲养间 1",
                        "v1",
                        json.dumps({"species": species, "rows": records}),
                    ),
                )
            conn.commit()
        question = "刘示例组10月养了多少小鼠"
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(
                conversation,
                "_plan",
                return_value={"intent": {"kind": "current_animals", "person": "刘示例", "species": "mouse"}},
            ) as planner,
        ):
            first = conversation.ask(ADMIN, {"question": question}, database_path=self.db)
            self.assertEqual(first["clarification"]["title"], "要查 2026-10 的哪一天？")
            self.assertEqual(
                first["context"],
                {
                    "kind": "current_animals",
                    "person": "刘示例",
                    "personRole": "pi",
                    "species": "mouse",
                    "source": "quantity_sheets",
                    "ledgerPeriod": "2026-10",
                },
            )
            answer = conversation.ask(
                ADMIN,
                {"question": "10 月 30 日当天的", "context": first["context"], "dialogue": first["dialogue"]},
                database_path=self.db,
            )
            planner.assert_called_once()
        self.assertEqual(answer["dialogue"]["question"], question)
        self.assertEqual(answer["context"], {**first["context"], "ledgerPeriod": "2026-10-30"})
        self.assertEqual(
            answer["summary"]["period"], {"asOf": "2026-10-30", "month": "2026-10", "recordedThrough": "2026-10-29"}
        )
        self.assertEqual(answer["summary"]["groups"][0]["recordedAnimals"], 12)
        self.assertNotIn("clarification", answer)

    def test_model_uses_the_pending_question_and_resets_it_on_a_new_topic(self):
        prompt = "上次接收登记的日期是哪天？"
        with patch.object(conversation, "_plan") as planner:
            planner.return_value = {"clarification": "要查看哪个饲养间？", "continuesPrevious": False}
            pending = conversation.ask(ADMIN, {"question": prompt}, database_path=self.db)
            planner.return_value = {"queries": [{"dataset": "rooms", "select": ["name"]}], "continuesPrevious": True}
            resumed = conversation.ask(
                ADMIN,
                {"question": "一号饲养间", "dialogue": pending["dialogue"]},
                database_path=self.db,
            )
            self.assertEqual(planner.call_args.args[4], {"question": prompt, "clarification": "要查看哪个饲养间？"})
            first_token = resumed["dialogue"]["queryToken"]
            self.assertRegex(first_token, r"^[0-9a-f]{32}$")
            self.assertEqual(
                resumed["dialogue"],
                {"question": prompt, "datasets": ["rooms"], "queryToken": first_token, "transition": "clarify"},
            )
            planner.return_value = {
                "queries": [{"dataset": "system_users", "select": ["role"]}],
                "continuesPrevious": False,
            }
            fresh = conversation.ask(
                ADMIN, {"question": "有哪些账号角色？", "dialogue": resumed["dialogue"]}, database_path=self.db
            )
        next_token = fresh["dialogue"]["queryToken"]
        self.assertNotEqual(first_token, next_token)
        self.assertNotIn(first_token, str(planner.call_args))
        self.assertEqual(
            fresh["dialogue"],
            {
                "question": "有哪些账号角色？",
                "datasets": ["system_users"],
                "queryToken": next_token,
                "transition": "new",
            },
        )

    def test_model_resolves_references_before_a_shortcut_can_treat_them_as_names(self):
        first = conversation.ask(ADMIN, {"question": "张三组目前养了多少只小鼠"}, database_path=self.db)
        self.assertEqual(first["summary"]["groups"][0]["recordedAnimals"], 12)
        self.assertEqual(first["summary"]["groups"][0]["missingCages"], 1)
        for question, delta, species in (
            ("按笼位图，他们组目前养了多少只小鼠", {}, "mouse"),
            ("他们组的兔子呢", {"species": "rabbit"}, "rabbit"),
            ("他们组的全部动物呢", {"person": "他们", "species": None}, None),
        ):
            with (
                self.subTest(question=question),
                patch.object(conversation, "_plan", return_value={"followUp": delta}) as planner,
            ):
                answer = conversation.ask(
                    ADMIN,
                    {"question": question, "context": first["context"], "dialogue": first["dialogue"]},
                    database_path=self.db,
                )
                planner.assert_called_once()
                self.assertEqual(answer["context"]["person"], "张三")
                self.assertEqual(answer["context"]["source"], "cage_map")
                self.assertEqual(answer["context"].get("species"), species)
                self.assertEqual(answer["dialogue"]["question"], first["dialogue"]["question"])
        with patch.object(
            conversation,
            "_plan",
            return_value={"intent": {"kind": "current_animals", "person": "他们组", "species": "rabbit"}},
        ):
            resumed = conversation.ask(
                ADMIN,
                {"question": "他们组的兔子呢", "context": first["context"], "dialogue": first["dialogue"]},
                database_path=self.db,
            )
            self.assertEqual(resumed["context"], {**first["context"], "species": "rabbit"})
        with patch.object(conversation, "DEEPSEEK_API_KEY", ""):
            for question in ("按笼位图，他们组目前养了多少只小鼠", "他们组的兔子呢"):
                answer = conversation.ask(
                    ADMIN, {"question": question, "context": first["context"]}, database_path=self.db
                )
                self.assertEqual(answer["context"]["person"], "张三")
                self.assertEqual(answer["context"]["species"], "rabbit" if "兔子" in question else "mouse")

    def test_asking_about_a_displayed_row_uses_its_original_key_after_reordering(self):
        first = self.query(dataset="rooms", select=["name"], orderBy=[{"field": "name"}], limit=1)
        page = query.query_page(ADMIN, {"token": first["page"]["token"], "offset": 1}, database_path=self.db)
        with closing(sqlite3.connect(self.db)) as conn:
            conn.execute("UPDATE rooms SET name='A' WHERE id='other-room'")
            conn.commit()
        body = {"question": "这一页第一条是哪个房间？", "record": {"token": page["reference"]}}
        with patch.object(
            conversation, "_plan", return_value={"record": {"row": 1, "select": ["id", "name"]}}
        ) as planner:
            answer = conversation.ask(ADMIN, body, database_path=self.db)
            self.assertEqual(planner.call_args.args[-1]["resultPage"], {"dataset": "rooms", "rows": 1})
            self.assertEqual(answer["results"][0]["rows"], [{"id": "other-room", "name": "A"}])
        with patch.object(conversation, "_plan", return_value={"queries": [{"dataset": "rooms"}]}):
            reply = conversation.ask(ADMIN, {**body, "record": {**body["record"], "row": 1}}, database_path=self.db)
            self.assertIn("所选记录", reply["clarification"]["title"])

    def test_current_room_scopes_counts_and_does_not_broaden_an_unsupported_question(self):
        plan = {
            "queries": [
                {
                    "dataset": "slots",
                    "filters": [{"field": "available", "op": "eq", "value": True}],
                    "metrics": [{"op": "count", "as": "free"}],
                }
            ]
        }
        for room, count in (("room", 2), ("other-room", 0)):
            with patch.object(conversation, "_plan", return_value=plan) as planner:
                answer = conversation.ask(
                    ADMIN, {"question": "这里还有几个空笼位？", "roomId": room}, database_path=self.db
                )
                self.assertEqual(planner.call_args.args[-1], {"currentRoom": True})
                self.assertEqual(answer["results"][0]["rows"], [{"free": count}])
            with patch.object(conversation, "_plan", side_effect=conversation.AssistantUnavailable):
                local = conversation.ask(
                    ADMIN, {"question": "这里还有几个空笼位？", "roomId": room}, database_path=self.db
                )
                self.assertEqual(local["textFormat"], "markdown")
                self.assertEqual(local["answer"], f"所选饲养间有 **{count} 个空笼位**。")
        with patch.object(conversation, "_plan", return_value={"queries": [{"dataset": "feeding_fee_monthly"}]}):
            with self.assertRaisesRegex(QueryError, "移除当前饲养间"):
                conversation.ask(ADMIN, {"question": "算饲养费", "roomId": "room"}, database_path=self.db)

    def test_model_can_complete_missing_fields_and_preserve_unmentioned_conditions(self):
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(conversation, "_plan") as planner,
        ):
            planner.return_value = {"intent": {"kind": "feeding_fee"}, "continuesPrevious": False}
            pending = conversation.ask(ADMIN, {"question": "上个月的饲养费"}, database_path=self.db)
            self.assertEqual(pending["context"], {"kind": "feeding_fee", "months": ["2026-11"]})
            self.assertIn("负责人姓名", pending["clarification"]["title"])
            planner.return_value = {"intent": {"kind": "feeding_fee", "person": "张三"}, "continuesPrevious": True}
            answer = conversation.ask(
                ADMIN,
                {"question": "项目负责人张三", "context": pending["context"], "dialogue": pending["dialogue"]},
                database_path=self.db,
            )
            self.assertEqual(answer["context"], {**pending["context"], "person": "张三", "personRole": "pi"})
            self.assertEqual(answer["summary"]["period"]["months"], ["2026-11"])

            planner.return_value = {"intent": {"kind": "feeding_fee", "person": "张三"}, "continuesPrevious": False}
            pending = conversation.ask(ADMIN, {"question": "张三的饲养费是多少"}, database_path=self.db)
            self.assertIn("哪些月份", pending["clarification"]["title"])
            answer = conversation.ask(
                ADMIN,
                {"question": "上上个月呢", "context": pending["context"], "dialogue": pending["dialogue"]},
                database_path=self.db,
            )
            self.assertEqual(answer["context"]["person"], "张三")
            self.assertEqual(answer["summary"]["period"]["months"], ["2026-10"])

    def test_business_scope_uses_the_server_calendar(self):
        today = date(2026, 12, 2)
        self.assertEqual(fee_period("过去三个月的饲养费？", today), (("2026-09", "2026-10", "2026-11"), None))
        self.assertEqual(fee_period("2026年9–11月的饲养费？", today), (("2026-09", "2026-10", "2026-11"), None))
        self.assertEqual(fee_period("2026 年 10 月到 11 月的饲养费？", today), (("2026-10", "2026-11"), None))
        self.assertEqual(fee_period("2025年9月、10月、11月？", today)[0], ("2025-09", "2025-10", "2025-11"))
        self.assertEqual(fee_period("上上个月费用？", today)[0], ("2026-10",))
        self.assertEqual(fee_period("本月至今的饲养费？", today), (("2026-12",), today))
        self.assertEqual(fee_period("本月饲养费？", today), (("2026-12",), None))
        self.assertEqual(fee_period("最近两个月？", date(2027, 1, 1))[0], ("2026-11", "2026-12"))
        with self.assertRaises(Clarification):
            fee_period("过去三个月截至今天？", today)
        with self.assertRaises(Clarification):
            fee_period("截至2026年10月的过去三个月？", today)

    def test_typed_animals_keep_joint_pi_and_use_local_authorized_follow_ups(self):
        with closing(sqlite3.connect(self.db)) as conn:
            conn.execute("UPDATE occupancies SET pi = '张三、李四' WHERE id = 'occupancy-6'")
            conn.commit()
        before = self.db.read_bytes()
        with patch.object(
            conversation, "_plan", return_value={"intent": {"kind": "current_animals", "person": "张三"}}
        ):
            first = conversation.ask(ADMIN, {"question": "张三教授目前养了多少只动物？"}, database_path=self.db)
        self.assertEqual(first["summary"]["source"], "cage_map")
        self.assertNotIn("clarification", first)
        reply = conversation.ask(
            ADMIN,
            {"question": "按笼位图", "context": first["context"], "action": {"source": "cage_map"}},
            database_path=self.db,
        )
        self.assertEqual(
            reply["summary"]["groups"],
            [
                {"pi": "张三", "recordedAnimals": 12, "activeCages": 3, "missingCages": 1},
                {"pi": "张三、李四", "recordedAnimals": 100, "activeCages": 1, "missingCages": 0},
            ],
        )
        self.assertIn({"label": "只看 张三、李四", "action": {"group": "张三、李四"}}, reply["followUps"])
        body = {"question": "查看未填数量的笼位", "context": reply["context"], "action": {"detail": "missing"}}
        with patch.object(conversation, "_plan") as planner:
            missing = conversation.ask(ADMIN, body, database_path=self.db)
            by_room = conversation.ask(
                ADMIN, {"question": "那按房间看", "context": reply["context"]}, database_path=self.db
            )
            with self.assertRaises(PermissionError):
                conversation.ask(ROOM_ADMIN, body, database_path=self.db)
            planner.assert_not_called()
        self.assertEqual(missing["results"][0]["targets"][0]["slotId"], "slot-2")
        self.assertEqual(by_room["results"][0]["targets"][0]["roomId"], "room")
        self.assertEqual(self.db.read_bytes(), before)

    def test_same_name_requires_selecting_an_iacuc_before_returning_counts(self):
        with closing(sqlite3.connect(self.db)) as conn:
            conn.executemany(
                "INSERT INTO researchers(id, account_key, name, updated_at, payload) VALUES(?, ?, '张三', 'v1', '{}')",
                [("person-1", "zhang1"), ("person-2", "zhang2")],
            )
            conn.commit()
        with patch.object(
            conversation, "_plan", return_value={"intent": {"kind": "current_animals", "person": "张三"}}
        ):
            first = conversation.ask(ADMIN, {"question": "张三养了多少只？"}, database_path=self.db)
        reply = conversation.ask(ADMIN, {"question": "按笼位图", "context": first["context"]}, database_path=self.db)
        self.assertNotIn("summary", reply)
        self.assertIn("多位", reply["answer"])
        self.assertEqual(reply["followUps"], [{"label": "只查 IACUC-1", "action": {"iacuc": "IACUC-1"}}])
        with patch.object(conversation, "_plan") as planner:
            selected = conversation.ask(
                ADMIN, {"question": "只查 IACUC-1", "context": reply["context"]}, database_path=self.db
            )
            planner.assert_not_called()
        self.assertEqual(selected["summary"]["iacuc"], "IACUC-1")
        self.assertEqual(selected["summary"]["groups"][0]["recordedAnimals"], 12)

    def test_group_rabbit_question_compares_sources_then_reads_each_authorized_count(self):
        with closing(sqlite3.connect(self.db)) as conn:
            conn.executemany(
                "UPDATE occupancies SET pi = '王小明', species = ? WHERE id = ?",
                [
                    ("兔子", "occupancy-1"),
                    ("rabbit", "occupancy-2"),
                    ("mouse", "occupancy-3"),
                    ("兔", "occupancy-4"),
                    ("兔", "occupancy-5"),
                    ("", "occupancy-6"),
                ],
            )
            conn.execute("UPDATE rooms SET payload=json_set(payload, '$.defaultSpecies','rabbit') WHERE id='room'")
            sheet = {"rows": [{"id": "row", "date": "2026-11-28", "animalCount": 7}]}
            conn.execute(
                """INSERT INTO quantity_sheets(id,month,pi,iacuc,room_id,room_name,updated_at,payload)
                   VALUES('s','2026-11','王小明','IACUC-1','room','饲养间 1','v1',?)""",
                (json.dumps(sheet),),
            )
            conn.commit()
        before = self.db.read_bytes()
        question = "王小明组目前养了多少只兔子"
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(conversation, "_plan") as planner,
        ):
            first = conversation.ask(ADMIN, {"question": question}, database_path=self.db)
            self.assertNotIn("clarification", first)
            self.assertIn("2026-11-28", first["answer"])
            self.assertIn("笼位图", first["answer"])
            self.assertIn("7 只", first["answer"])
            self.assertIn("物种", " ".join(first["evidence"]["missing"]))
            self.assertEqual(
                first["context"],
                {"kind": "current_animals", "person": "王小明", "personRole": "pi", "species": "rabbit"},
            )
            self.assertEqual([r["dataset"] for r in first["results"]], ["occupancies", "quantity_sheets"])
            self.assertEqual(
                [item["action"] for item in first["followUps"]], [{"source": "cage_map"}, {"source": "quantity_sheets"}]
            )
            cages = conversation.ask(
                ADMIN, {"question": "那按笼位图吧", "context": first["context"]}, database_path=self.db
            )
            explicit = conversation.ask(ADMIN, {"question": "按笼位图，" + question}, database_path=self.db)
            self.assertEqual({**explicit, "dialogue": cages["dialogue"]}, cages)
            ledger = conversation.ask(
                ADMIN,
                {"question": "按数量统计表", "context": cages["context"], "action": {"source": "quantity_sheets"}},
                database_path=self.db,
            )
            with self.assertRaises(PermissionError):
                conversation.ask(ROOM_ADMIN, {"question": question}, database_path=self.db)
            planner.assert_not_called()
        self.assertEqual(cages["summary"]["source"], "cage_map")
        self.assertEqual(cages["summary"]["species"], "兔")
        self.assertEqual(
            cages["summary"]["groups"], [{"pi": "王小明", "recordedAnimals": 12, "activeCages": 2, "missingCages": 1}]
        )
        self.assertIn("1 个在用笼位的物种未能确认", cages["summary"]["notes"][0])
        self.assertEqual(ledger["summary"]["period"]["recordedThrough"], "2026-11-28")
        self.assertEqual(ledger["summary"]["groups"][0]["recordedAnimals"], 7)
        self.assertEqual(ledger["context"]["source"], "quantity_sheets")
        self.assertEqual(self.db.read_bytes(), before)

    def test_model_plan_normalizes_lone_group_name_and_reports_no_available_source(self):
        with patch.object(
            conversation,
            "_plan",
            return_value={
                "intent": {"kind": "current_animals", "person": "王小明组", "group": "王小明组", "species": "兔子"}
            },
        ):
            answer = conversation.ask(ADMIN, {"question": "一共有多少只兔子在王小明组？"}, database_path=self.db)
        self.assertEqual(
            answer["context"], {"kind": "current_animals", "person": "王小明", "personRole": "pi", "species": "rabbit"}
        )
        self.assertIn("都没有", answer["answer"])
        self.assertNotIn("clarification", answer)

    def test_fee_headline_keeps_the_requested_metric_when_changing_months(self):
        with patch.object(
            conversation,
            "_plan",
            return_value={"intent": {"kind": "feeding_fee", "person": "张三", "feeMetric": "payableAmount"}},
        ):
            first = conversation.ask(ADMIN, {"question": "张三组10月应缴多少饲养费？"}, database_path=self.db)
        second = conversation.ask(ADMIN, {"question": "9月呢", "context": first["context"]}, database_path=self.db)
        self.assertEqual(first["summary"]["feeMetric"], "payableAmount")
        self.assertEqual(second["summary"]["feeMetric"], "payableAmount")

    def test_fee_species_followup_preserves_the_original_question_through_later_turns(self):
        question = "刘胜教授10月份饲养费多少？"
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(
                conversation, "_plan", return_value={"intent": {"kind": "feeding_fee", "person": "刘胜"}}
            ) as planner,
        ):
            reply = conversation.ask(ADMIN, {"question": question}, database_path=self.db)
            for text, species, month in (
                ("猴子呢", "monkey", "2026-10"),
                ("9月呢", "monkey", "2026-09"),
                ("那兔子的呢？", "rabbit", "2026-09"),
            ):
                reply = conversation.ask(
                    ADMIN,
                    {"question": text, "context": reply["context"], "dialogue": reply["dialogue"]},
                    database_path=self.db,
                )
                self.assertEqual(
                    reply["context"], {"kind": "feeding_fee", "person": "刘胜", "months": [month], "species": species}
                )
                self.assertEqual(reply["dialogue"]["question"], question)
                self.assertEqual(reply["summary"]["kind"], "feeding_fee")
                self.assertNotIn("clarification", reply)
            planner.assert_called_once()

    def test_unfiltered_model_fee_query_is_replanned_before_reading_amounts(self):
        context = {"kind": "feeding_fee", "person": "张三", "months": ["2026-10"], "species": "monkey"}
        raw = {"queries": [{"dataset": "feeding_fee_monthly"}]}
        body = {
            "question": "只想看单位给他们承担的那部分",
            "context": context,
            "dialogue": {"question": "张三10月的猴子饲养费多少"},
        }
        with patch.object(
            conversation, "_plan", side_effect=[raw, {"followUp": {"feeMetric": "supportAmount"}}]
        ) as planner:
            reply = conversation.ask(ADMIN, body, database_path=self.db)
            self.assertTrue(planner.call_args.args[5]["requireSpeciesFeeIntent"])
            self.assertEqual(reply["context"], {**context, "feeMetric": "supportAmount"})
        with (
            patch.object(conversation, "_plan", return_value=raw),
            patch.object(conversation, "run_queries") as execute,
        ):
            pending = conversation.ask(ADMIN, body, database_path=self.db)
            self.assertIn("clarification", pending)
            self.assertEqual(pending["context"], context)
            execute.assert_not_called()

    def test_partial_model_intent_refines_the_scope_and_explicit_new_topic_starts_fresh(self):
        context = {"kind": "feeding_fee", "person": "张三", "months": ["2026-10"], "iacuc": "Z2026001"}
        plan = {"intent": {"kind": "feeding_fee", "species": "monkey", "feeMetric": "supportAmount"}}
        body = {
            "question": "想单独核一下猕猴由单位承担的那部分",
            "context": context,
            "dialogue": {"question": "张三10月的饲养费"},
        }
        with patch.object(conversation, "_plan", return_value=plan) as planner:
            answer = conversation.ask(ADMIN, body, database_path=self.db)
            self.assertEqual(answer["context"], {**context, "species": "monkey", "feeMetric": "supportAmount"})
            planner.return_value = {**plan, "continuesPrevious": False}
            fresh = conversation.ask(ADMIN, body, database_path=self.db)
            self.assertNotIn("person", fresh["context"])
            self.assertNotIn("iacuc", fresh["context"])

    def test_initial_fee_plan_cannot_silently_drop_a_requested_species(self):
        intent = {"kind": "feeding_fee", "person": "张三"}
        with patch.object(
            conversation, "_plan", side_effect=[{"intent": intent}, {"intent": {**intent, "species": "monkey"}}]
        ) as planner:
            reply = conversation.ask(ADMIN, {"question": "张三教授10月养猴子的费用是多少？"}, database_path=self.db)
        self.assertEqual(planner.call_count, 2)
        self.assertEqual(reply["context"]["species"], "monkey")
        self.assertEqual(reply["summary"]["species"], "猴")

    def test_typed_fee_carries_month_scope_into_follow_up_without_calling_the_model(self):
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(
                conversation, "_plan", return_value={"intent": {"kind": "feeding_fee", "person": "张三"}}
            ) as planner,
        ):
            first = conversation.ask(ADMIN, {"question": "张三过去三个月的饲养费？"}, database_path=self.db)
            second = conversation.ask(
                ADMIN, {"question": "那只看 10 月", "context": first["context"]}, database_path=self.db
            )
            iso = conversation.ask(
                ADMIN, {"question": "只看 2026-10", "context": first["context"]}, database_path=self.db
            )
        self.assertEqual(planner.call_count, 1)
        self.assertEqual(first["summary"]["period"]["months"], ["2026-09", "2026-10", "2026-11"])
        self.assertEqual(second["summary"]["period"]["months"], ["2026-10"])
        self.assertEqual(second["summary"]["person"], "张三")
        self.assertEqual(iso["context"], second["context"])

    def test_empty_fee_result_keeps_the_principal_when_a_follow_up_changes_the_month(self):
        before = self.db.read_bytes()
        question = "张三上个月饲养费多少钱？"
        history = [{"role": "user", "content": question}]
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(
                conversation,
                "_plan",
                side_effect=[
                    {"intent": {"kind": "feeding_fee", "person": "张三"}},
                    {"intent": {"kind": "feeding_fee", "person": "李四"}},
                ],
            ) as planner,
        ):
            first = conversation.ask(ADMIN, {"question": question}, database_path=self.db)
            october = conversation.ask(
                ADMIN,
                {"question": "上上个月呢", "history": history, "context": first["context"]},
                database_path=self.db,
            )
            unclear = conversation.ask(
                ADMIN, {"question": "13月呢", "context": october["context"]}, database_path=self.db
            )
            current = conversation.ask(
                ADMIN, {"question": "本月至今呢", "context": unclear["context"]}, database_path=self.db
            )
            self.assertEqual(planner.call_count, 1)
            new_person = conversation.ask(
                ADMIN,
                {"question": "李四上上个月的饲养费呢？", "history": history, "context": current["context"]},
                database_path=self.db,
            )
        self.assertEqual(first["summary"]["groups"], [])
        self.assertEqual(first["context"], {"person": "张三", "kind": "feeding_fee", "months": ["2026-11"]})
        self.assertEqual(october["context"], {"person": "张三", "kind": "feeding_fee", "months": ["2026-10"]})
        self.assertEqual(october["summary"]["period"]["months"], ["2026-10"])
        self.assertEqual(unclear["context"], october["context"])
        self.assertEqual(unclear["answer"], "请提供有效的月份")
        self.assertEqual(current["context"]["cutoff"], "2026-12-02")
        self.assertEqual(current["summary"]["person"], "张三")
        self.assertEqual(new_person["summary"]["person"], "李四")
        self.assertEqual(new_person["summary"]["period"]["months"], ["2026-10"])
        self.assertEqual(planner.call_count, 2)
        self.assertEqual(self.db.read_bytes(), before)

    def test_model_plans_a_standalone_colloquial_fee_period(self):
        period = {"text": "上个季度", "startMonth": "2026-07", "endMonth": "2026-09"}
        plan = {"intent": {"kind": "feeding_fee", "person": "张三", "period": period}}
        actor_lookup = Mock(return_value=ADMIN)
        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
            patch.object(conversation, "DEEPSEEK_API_KEY", "test-configured"),
            patch.object(conversation, "deepseek_chat_json", return_value=(plan, {})) as planner,
        ):
            answer = conversation.ask(
                ADMIN, {"question": "张三上个季度的饲养费？"}, refresh_actor=actor_lookup, database_path=self.db
            )
        planner.assert_called_once()
        actor_lookup.assert_called_once_with()
        self.assertEqual(answer["summary"]["person"], "张三")
        self.assertEqual(answer["summary"]["period"]["months"], ["2026-07", "2026-08", "2026-09"])

    def test_model_follow_ups_preserve_local_scope_and_send_only_the_kind(self):
        fee_context = {
            "kind": "feeding_fee",
            "person": "张三",
            "personRole": "pi",
            "group": "张三、站内甲",
            "iacuc": "INTERNAL-31",
            "months": ["2026-11"],
        }
        animal_context = {"kind": "current_animals", "person": "张三", "source": "cage_map", "species": "rabbit"}
        period = {"text": "上个季度", "startMonth": "2026-07", "endMonth": "2026-09"}
        cases = (
            (
                "那上个季度总费用是多少？",
                fee_context,
                {"period": period},
                {**fee_context, "months": ["2026-07", "2026-08", "2026-09"]},
            ),
            (
                "用表里记下来的结余算吧",
                animal_context,
                {"source": "quantity_sheets"},
                {**animal_context, "source": "quantity_sheets"},
            ),
        )
        history = [
            {"role": "user", "content": "张三的记录"},
            {"role": "assistant", "content": "PRIVATE_ASSISTANT_ANSWER"},
        ]
        for question, context, change, expected in cases:
            with (
                self.subTest(change=change),
                patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
                patch.object(conversation, "DEEPSEEK_API_KEY", "test-configured"),
                patch.object(conversation, "deepseek_chat_json", return_value=({"followUp": change}, {})) as planner,
            ):
                answer = conversation.ask(
                    ADMIN, {"question": question, "context": context, "history": history}, database_path=self.db
                )
                self.assertEqual(answer["context"], expected)
                outbound = json.loads(planner.call_args.args[1])
                self.assertEqual(outbound["contextKind"], context["kind"])
                self.assertEqual(outbound["previousQuestions"], ["张三的记录"])
                self.assertEqual(outbound["question"], question)
                for private in ("INTERNAL-31", "站内甲", "PRIVATE_ASSISTANT_ANSWER", "PRIVATE_ROW_NOTE"):
                    self.assertNotIn(private, planner.call_args.args[1])

    def test_invalid_or_mixed_model_follow_up_cannot_execute_a_read(self):
        context = {"kind": "feeding_fee", "person": "张三", "months": ["2026-11"]}
        period = {"text": "上个季度", "startMonth": "2026-07", "endMonth": "2026-09"}
        plans = (
            {"followUp": {"period": {**period, "text": "上半年"}}},
            {"followUp": {"period": {**period, "endMonth": "2030-09"}}},
            {"followUp": {"period": period, "person": "李四"}},
            {"followUp": {"period": period}, "queries": [CURRENT_ANIMALS]},
        )
        for plan in plans:
            with (
                self.subTest(plan=plan),
                patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
                patch.object(conversation, "_plan", return_value=plan),
                patch.object(conversation, "business_answer") as business,
                patch.object(conversation, "run_queries") as execute,
            ):
                try:
                    answer = conversation.ask(
                        ADMIN, {"question": "那上个季度呢？", "context": context}, database_path=self.db
                    )
                except conversation.AssistantModelError:
                    pass
                else:
                    self.assertEqual(answer["results"], [])
                    self.assertEqual(answer.get("context", context), context)
                business.assert_not_called()
                execute.assert_not_called()

    def test_multiple_people_headcount_defers_to_the_model(self):
        question = "想看**各组只数**，还是看**合计只数**？"
        with patch.object(conversation, "_plan", return_value={"clarification": question}) as planner:
            answer = conversation.ask(ADMIN, {"question": "张三和李四有多少只兔子？"}, database_path=self.db)
        planner.assert_called_once()
        self.assertEqual(answer["textFormat"], "markdown")
        self.assertEqual(answer["clarification"]["title"], question)
        self.assertEqual(answer["answer"], question)

    def test_untyped_fee_plan_does_not_treat_an_experiment_owner_as_the_pi(self):
        question = "实验负责人张三上个月饲养费多少？"
        context = {"kind": "feeding_fee", "person": "张三", "personRole": "owner", "months": ["2026-11"]}
        plan = {"queries": [{"dataset": "feeding_fee_monthly"}]}
        with (
            patch.object(conversation, "_plan", return_value=plan) as planner,
            patch.object(conversation, "run_queries") as execute,
        ):
            answer = conversation.ask(ADMIN, {"question": question}, database_path=self.db)
            continued = conversation.ask(
                ADMIN,
                {"question": "那上个季度呢？", "context": context, "dialogue": answer["dialogue"]},
                database_path=self.db,
            )
            execute.assert_not_called()
            self.assertIn("关联 IACUC", answer["dialogue"]["clarification"])
            self.assertEqual(continued["dialogue"]["question"], question)
            self.assertEqual(continued["clarification"]["title"], "请确认这次要核对的月份和关联 IACUC。")
            self.assertEqual(continued["context"], context)

            fee_queries = [
                {
                    "dataset": "feeding_fee_monthly",
                    "filters": [{"field": "pi", "op": "person", "value": person}],
                    "select": ["pi", "month", "grossAmount", "supportAmount", "payableAmount", "status", "source"],
                }
                for person in ("李四", "王五")
            ]
            planner.return_value = {"queries": fee_queries, "continuesPrevious": False}
            execute.return_value = [
                {"dataset": "feeding_fee_monthly", "rows": [], "nextOffset": None} for _ in fee_queries
            ]
            new_question = "李四和王五上个月的饲养费分别是多少？"
            fresh = conversation.ask(
                ADMIN,
                {"question": new_question, "context": context, "dialogue": continued["dialogue"]},
                database_path=self.db,
            )
            execute.assert_called_once()
            self.assertEqual(fresh["dialogue"]["question"], new_question)
            self.assertEqual(fresh["dialogue"]["datasets"], ["feeding_fee_monthly"])
            self.assertTrue(fresh["dialogue"]["queryToken"])
            for requested, actual in zip(fee_queries, execute.call_args.args[1], strict=True):
                self.assertIn(requested["filters"][0], actual["filters"])
                self.assertTrue(any(item["field"] == "month" for item in actual["filters"]))
                self.assertNotIn("张三", str(actual["filters"]))

    def test_registered_routes_authorize_the_account_and_return_a_real_read_only_ask_result(self):
        handler = HandlerSupportMixin()
        handler.path = "/api/assistant/ask"
        handler.headers = {}
        handler.require_user = Mock(return_value=ROOM_ADMIN)
        handler.current_user = Mock()
        handler.read_json_body = Mock()
        handler.send_json = Mock()
        with patch.object(query, "DB_PATH", self.db):
            handler.read_json_body.return_value = {"dataset": "rooms"}
            for method, path in (("GET", "/api/assistant/catalog"), ("POST", "/api/assistant/query")):
                with self.subTest(path=path):
                    self.assertTrue(API_ROUTER.handle(method, path, handler))
                    self.assertEqual(handler.send_json.call_args.args[1], 403)
            handler.read_json_body.return_value = {"question": "当前有哪些待进驻任务"}
            self.assertTrue(API_ROUTER.handle("POST", "/api/assistant/ask", handler))
            self.assertEqual(handler.send_json.call_args.args[1], 403)

        handler.require_user.return_value = handler.current_user.return_value = ADMIN
        handler.read_json_body.return_value = {"question": "统计张三名下在用笼位的已登记与未登记只数"}
        with (
            patch.object(conversation, "_plan", return_value={"queries": [CURRENT_ANIMALS]}),
            patch.object(query, "DB_PATH", self.db),
        ):
            self.assertTrue(API_ROUTER.handle("POST", "/api/assistant/ask", handler))
        self.assertIn("12 只", handler.send_json.call_args.args[0]["answer"])
        self.assertEqual(handler.send_json.call_count, 4)

    def test_ask_pages_keep_the_query_scope_order_and_navigation(self):
        handler = HandlerSupportMixin()
        handler.path = "/api/assistant/ask"
        handler._request_id = "0123456789abcdef"
        handler.headers = {}
        handler.require_user = handler.current_user = Mock(return_value=ADMIN)
        handler.read_json_body = Mock(return_value={"question": "请列出空笼位编号，按倒序"})
        handler.send_json = Mock()
        request = {
            "dataset": "slots",
            "select": ["id", "rack.name"],
            "filters": [{"field": "available", "op": "eq", "value": True}],
            "orderBy": [{"field": "id", "direction": "desc"}],
            "limit": 1,
        }
        with (
            patch.object(conversation, "_plan", return_value={"queries": [request]}) as planner,
            patch.object(conversation, "_review", return_value={"status": "ok"}),
            patch.object(query, "DB_PATH", self.db),
        ):
            self.assertTrue(API_ROUTER.handle("POST", "/api/assistant/ask", handler))
            answer = handler.send_json.call_args.args[0]
            self.assertEqual(answer["requestId"], handler._request_id)
            self.assertEqual(answer["textFormat"], "markdown")
            self.assertTrue(answer["answer"].startswith("本页列出 **1 个可用空笼位**。\n\n"))
            self.assertNotIn("架 1", answer["answer"])
            (first,) = answer["results"]
            self.assertEqual(first["rows"], [{"id": "slot-7", "rack.name": "架 1"}])
            self.assertIsNone(first["page"]["previousOffset"])
            handler.path = "/api/assistant/query/page"
            handler.read_json_body.return_value = {"token": first["page"]["token"], "offset": first["nextOffset"]}
            self.assertTrue(API_ROUTER.handle("POST", "/api/assistant/query/page", handler))
            second = handler.send_json.call_args.args[0]
            self.assertEqual(second["rows"], [{"id": "slot-5", "rack.name": "架 1"}])
            self.assertEqual(second["columns"], first["columns"])
            self.assertEqual(second["targets"][0]["slotId"], "slot-5")
            self.assertIsNone(second["nextOffset"])
            handler.read_json_body.return_value["offset"] = second["page"]["previousOffset"]
            self.assertTrue(API_ROUTER.handle("POST", "/api/assistant/query/page", handler))
            revisited = handler.send_json.call_args.args[0]
            self.assertTrue(revisited["reference"])
            self.assertEqual({**revisited, "reference": first["reference"]}, first)
            planner.assert_called_once()
