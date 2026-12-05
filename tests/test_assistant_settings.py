"""Assistant policy is versioned independently and enforced at every read boundary."""

import json
import socket
import sqlite3
import tempfile
import unittest
from contextlib import closing, contextmanager
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

from server_app.domains.assistant_query import conversation, paging, query, settings
from server_app.domains.assistant_query.model import QueryError
from server_app.domains.state.entity_rules import empty_state
from server_app.domains.state.persistence import write_normalized_state
from server_app.persistence.bootstrap import initialize_schema
from server_app.repositories.infrastructure import insert_room_record
from server_app.repositories.payload import read_updated_at, set_setting
from server_app.shared.concurrency import StaleWriteError
from server_app.web.assistant_query import AskStream
from server_app.web.handler_support import HandlerSupportMixin
from server_app.web.router_registry import API_ROUTER

ADMIN = {"id": "admin-a", "role": "admin", "active": True}
OTHER_ADMIN = {"id": "admin-b", "role": "admin", "active": True}
ROOM_ADMIN = {"id": "room-admin", "role": "room_admin", "active": True}
READ_ROOMS = {"dataset": "rooms", "select": ["id"]}
SETTINGS_PATH = "/api/assistant/settings"
ACCESS_PATH = "/api/assistant/access"


def policy(enabled=True, *, mode="all_users", users=(), version=None, all_data=None):
    return {
        "enabled": enabled,
        "accessMode": mode,
        "allowedUserIds": list(users),
        "expectedUpdatedAt": version,
        **({"allowAllData": all_data} if all_data is not None else {}),
    }


class AssistantSettingsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "assistant.sqlite"
        with self.connect() as conn:
            with patch("server_app.persistence.bootstrap.ensure_seed_images"):
                initialize_schema(conn)
            conn.execute("UPDATE users SET id = ? WHERE role = 'admin'", (ADMIN["id"],))
            conn.executemany(
                """INSERT INTO users(id, username, display_name, password_hash, role, room_ids,
                                     active, created_at, updated_at) VALUES (?, ?, ?, 'SECRET', ?, '[]', ?, '', '')""",
                [(actor["id"], actor["id"], actor["id"], actor["role"], 1) for actor in (OTHER_ADMIN, ROOM_ADMIN)]
                + [("inactive", "inactive", "inactive", "admin", 0)],
            )
            set_setting(conn, "baseRate", 4.5, "2026-01-01T00:00:00+00:00")

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path)) as conn:
            conn.row_factory = sqlite3.Row
            with conn:
                yield conn

    def save(self, body, actor=ADMIN):
        with self.connect() as conn:
            return settings.save(conn, actor, body)

    def read(self, actor=ADMIN):
        with self.connect() as conn:
            return settings.read(conn, actor)

    def audit_count(self):
        with self.connect() as conn:
            return conn.execute(
                "SELECT COUNT(*) FROM audit_events WHERE action = 'assistant_settings.updated'"
            ).fetchone()[0]

    def test_default_versioned_changes_audited_and_business_version_independent(self):
        with self.connect() as conn:
            before_business = read_updated_at(conn)
        with patch.object(settings, "DEEPSEEK_API_KEY", "SECRET"), patch.object(settings, "DEEPSEEK_MODEL", "model"):
            self.assertEqual(
                self.read(),
                {
                    "item": {
                        "enabled": True,
                        "accessMode": "all_users",
                        "allowedUserIds": [],
                        "allowAllData": True,
                        "updatedAt": None,
                    },
                    "canUse": True,
                    "model": {"configured": True, "name": "model"},
                },
            )
        self.assertIsNone(self.save(policy())["item"]["updatedAt"])
        after = self.save(policy(mode="selected_admins", users=[OTHER_ADMIN["id"], OTHER_ADMIN["id"]]))
        version = after["item"]["updatedAt"]
        self.assertTrue(version)
        self.assertFalse(after["canUse"])
        self.assertEqual(after["item"]["allowedUserIds"], [OTHER_ADMIN["id"]])
        self.assertTrue(self.read(OTHER_ADMIN)["canUse"])
        self.assertEqual(self.save(policy(mode="selected_admins", users=[OTHER_ADMIN["id"]], version=version)), after)
        with self.assertRaises(StaleWriteError):
            self.save(policy(False))
        self.assertEqual(self.audit_count(), 1)
        with self.connect() as conn:
            self.assertEqual(read_updated_at(conn), before_business)
            event = conn.execute(
                "SELECT entity_type, entity_id FROM audit_events WHERE action = 'assistant_settings.updated'"
            ).fetchone()
            self.assertEqual(tuple(event), ("assistant_settings", "default"))

    def test_grants_require_current_active_administrators_and_changes_are_atomic(self):
        for user_id in ("missing", ROOM_ADMIN["id"], "inactive"):
            with self.subTest(user_id=user_id), self.assertRaisesRegex(QueryError, "重新选择"):
                self.save(policy(mode="selected_admins", users=[user_id]))
        with self.assertRaisesRegex(QueryError, "至少选择"):
            self.save(policy(mode="selected_admins"))
        with self.assertRaises(PermissionError):
            self.save(policy(False), ROOM_ADMIN)
        with patch.object(settings, "write_audit_events", side_effect=RuntimeError("audit failed")):
            with self.assertRaisesRegex(RuntimeError, "audit failed"):
                self.save(policy(False, mode="selected_admins"))
        self.assertIsNone(self.read()["item"]["updatedAt"])
        self.assertEqual(self.audit_count(), 0)

        selected = self.save(policy(mode="selected_admins", users=[ADMIN["id"], OTHER_ADMIN["id"]]))["item"]
        with self.connect() as conn:
            conn.execute("UPDATE users SET role = 'room_admin' WHERE id = ?", (OTHER_ADMIN["id"],))
        with self.assertRaises(PermissionError):
            self.read(OTHER_ADMIN)
        with self.assertRaises(PermissionError):
            self.save(policy(False, version=selected["updatedAt"]), OTHER_ADMIN)
        with self.assertRaises(PermissionError):
            query.query_data(OTHER_ADMIN, READ_ROOMS, database_path=self.path)
        for access in ("all_admins", "selected_admins"):
            with self.subTest(access=access), self.assertRaisesRegex(QueryError, "重新选择"):
                self.save(policy(mode=access, users=[OTHER_ADMIN["id"]], version=selected["updatedAt"]))
        restored = self.save(policy(mode="all_admins", users=[ADMIN["id"]], version=selected["updatedAt"]))
        self.assertEqual(restored["item"]["allowedUserIds"], [])
        self.assertTrue(restored["canUse"])
        self.assertEqual(self.audit_count(), 2)

    def test_disabled_or_filtered_out_policy_blocks_every_read_before_external_planning(self):
        disabled = self.save(policy(False, mode="selected_admins"))["item"]
        for actor in (ADMIN, OTHER_ADMIN):
            self.assertFalse(self.read(actor)["canUse"])
            with patch.object(conversation, "_plan") as plan:
                for read, args in (
                    (query.describe_catalog, ()),
                    (query.query_data, (READ_ROOMS,)),
                    (conversation.ask, ({"question": "房间列表"},)),
                ):
                    with self.assertRaisesRegex(PermissionError, "已关闭"):
                        read(actor, *args, database_path=self.path)
                plan.assert_not_called()
        self.save(policy(mode="selected_admins", users=[OTHER_ADMIN["id"]], version=disabled["updatedAt"]))
        self.assertTrue(query.describe_catalog(OTHER_ADMIN, database_path=self.path)["datasets"])
        self.assertEqual(query.query_data(OTHER_ADMIN, READ_ROOMS, database_path=self.path)["rows"], [])
        with self.assertRaisesRegex(PermissionError, "未获得"):
            query.describe_catalog(ADMIN, database_path=self.path)
        self.assertFalse(self.read(ADMIN)["canUse"])

    def test_all_users_get_the_full_catalog_and_rooms_with_a_settings_free_access_check(self):
        with self.connect() as conn:
            for room in ("assigned", "other-room"):
                insert_room_record(conn, {"id": room, "name": room})
        staff = {**ROOM_ADMIN, "roomIds": ["assigned"]}
        self.assertEqual(
            query.describe_catalog(staff, database_path=self.path),
            query.describe_catalog(ADMIN, database_path=self.path),
        )
        self.assertEqual(
            query.query_data(staff, READ_ROOMS, database_path=self.path)["rows"],
            [{"id": "assigned"}, {"id": "other-room"}],
        )
        handler = HandlerSupportMixin()
        handler.headers = {}
        handler.require_user = Mock(return_value=staff)
        handler.send_json = Mock()
        with patch("server_app.web.assistant_query.connect_db", side_effect=self.connect):
            self.assertTrue(API_ROUTER.handle("GET", ACCESS_PATH, handler))
            handler.send_json.assert_called_once_with({"canUse": True, "dataScope": "all"})
            handler.send_json.reset_mock()
            self.assertTrue(API_ROUTER.handle("GET", SETTINGS_PATH, handler))
            self.assertEqual(handler.send_json.call_args.args[1], 403)

        admin_only = self.save(policy(mode="all_admins"))["item"]
        with self.assertRaisesRegex(PermissionError, "未获得"):
            query.query_data(staff, READ_ROOMS, database_path=self.path)
        self.assertTrue(self.read()["canUse"])
        selected = self.save(policy(mode="selected_users", users=[staff["id"]], version=admin_only["updatedAt"]))[
            "item"
        ]
        self.assertFalse(self.read()["canUse"])
        self.assertTrue(query.query_data(staff, READ_ROOMS, database_path=self.path)["rows"])
        with self.assertRaisesRegex(QueryError, "重新选择"):
            self.save(policy(mode="selected_users", users=["inactive"], version=selected["updatedAt"]))
        self.save(policy(False, version=selected["updatedAt"]))
        with self.assertRaisesRegex(PermissionError, "已关闭"):
            query.query_data(staff, READ_ROOMS, database_path=self.path)

    def test_page_references_expire_and_cannot_be_used_across_accounts_or_scopes(self):
        with self.connect() as conn:
            for room in ("assigned", "other-room"):
                insert_room_record(conn, {"id": room, "name": room})
            conn.execute("UPDATE users SET room_ids = ? WHERE id = ?", ('["assigned"]', ROOM_ADMIN["id"]))
        first = query.query_data(ROOM_ADMIN, {**READ_ROOMS, "limit": 1}, database_path=self.path)
        page = {"token": first["page"]["token"], "offset": first["nextOffset"]}
        self.assertEqual(query.query_page(ROOM_ADMIN, page, database_path=self.path)["rows"], [{"id": "other-room"}])
        with self.assertRaises(paging.PageExpired):
            query.query_page(OTHER_ADMIN, page, database_path=self.path)
        record = {"question": "追问这条", "record": {"token": first["reference"], "row": 1}}
        with self.assertRaises(paging.PageExpired):
            conversation.ask(OTHER_ADMIN, record, database_path=self.path)
        self.save(policy(all_data=False))
        with self.assertRaisesRegex(PermissionError, "数据范围已变化"):
            conversation.ask(ROOM_ADMIN, record, database_path=self.path)
        with self.assertRaisesRegex(query.QueryError, "饲养间不可用"):
            conversation.ask(
                ROOM_ADMIN, {"question": "这里有哪些笼位", "roomId": "other-room"}, database_path=self.path
            )
        with self.assertRaisesRegex(PermissionError, "数据范围已变化"):
            query.query_page(ROOM_ADMIN, page, database_path=self.path)
        self.assertEqual(
            query.query_data(ROOM_ADMIN, READ_ROOMS, database_path=self.path)["rows"], [{"id": "assigned"}]
        )

        handler = HandlerSupportMixin()
        handler.path = "/api/assistant/query/page"
        handler.headers = {}
        handler.require_user = Mock(return_value=ADMIN)
        handler.send_json = Mock()
        first = query.query_data(ADMIN, {**READ_ROOMS, "limit": 1}, database_path=self.path)
        handler.read_json_body = Mock(return_value={"token": first["page"]["token"], "offset": 1})
        with patch.object(paging, "monotonic", return_value=float("inf")), patch.object(query, "DB_PATH", self.path):
            self.assertTrue(API_ROUTER.handle("POST", "/api/assistant/query/page", handler))
            self.assertEqual(handler.send_json.call_args.args[1], 410)

    def test_restricted_queries_apply_room_scope_before_details_joins_and_aggregates(self):
        state = empty_state()
        state.update(
            rooms=[{"id": "assigned", "name": "授权房间"}, {"id": "other", "name": "其他房间"}],
            racks=[{"id": f"rack-{room}", "roomId": room, "name": room} for room in ("assigned", "other")],
            slots=[
                {"id": f"slot-{room}", "rackId": f"rack-{room}", "row": 1, "col": 1, "status": "active"}
                for room in ("assigned", "other")
            ],
            occupancies=[
                {
                    "id": f"occ-{room}",
                    "slotId": f"slot-{room}",
                    "roomId": room,
                    "pi": "张三",
                    "status": "active",
                    "species": "mouse",
                    "animalCount": count,
                }
                for room, count in (("assigned", 5), ("other", 50))
            ],
        )
        with self.connect() as conn:
            write_normalized_state(conn, state, "2026-12-01")
            conn.execute("UPDATE users SET room_ids = ? WHERE id = ?", ('["assigned"]', ROOM_ADMIN["id"]))
            conn.executemany(
                """INSERT INTO quantity_sheets(id,month,pi,iacuc,room_id,room_name,updated_at,payload)
                   VALUES (?, '2026-10', '张三', ?, ?, ?, 'v1', ?)""",
                [
                    (
                        f"sheet-{room}",
                        f"Z-{room}",
                        room,
                        room,
                        json.dumps(
                            {
                                "species": "mouse",
                                "rows": [
                                    {"id": room, "date": "2026-10-30", "animalCount": count, "cageCount": count // 2}
                                ],
                            }
                        ),
                    )
                    for room, count in (("assigned", 8), ("other", 80))
                ],
            )

        preference = self.save(policy(all_data=False))["item"]
        with self.connect() as conn:
            self.assertEqual(settings.read_access(conn, ROOM_ADMIN), {"canUse": True, "dataScope": "authorized"})
            self.assertEqual(settings.read_access(conn, ADMIN), {"canUse": True, "dataScope": "all"})
        # A stale actor or a client-supplied room cannot widen the stored scope.
        staff = {**ROOM_ADMIN, "roomIds": ["assigned", "other"]}
        self.assertEqual(query.query_data(staff, READ_ROOMS, database_path=self.path)["rows"], [{"id": "assigned"}])
        details = query.query_data(
            staff, {"dataset": "quantity_rows", "select": ["sheetId", "sheet.room.name"]}, database_path=self.path
        )
        self.assertEqual(details["rows"], [{"sheetId": "sheet-assigned", "sheet.room.name": "授权房间"}])
        catalog = {item["id"] for item in query.describe_catalog(staff, database_path=self.path)["datasets"]}
        self.assertTrue({"rooms", "quantity_sheets", "inspections"} <= catalog)
        self.assertTrue({"system_users", "audit_events", "feeding_fee_monthly"}.isdisjoint(catalog))
        with self.assertRaises(PermissionError):
            query.query_data(staff, {"dataset": "system_users"}, database_path=self.path)

        current = conversation.ask(staff, {"question": "按笼位图，张三组目前养了多少只小鼠？"}, database_path=self.path)
        self.assertEqual(current["summary"]["groups"][0]["recordedAnimals"], 5)
        with self.assertRaisesRegex(PermissionError, "饲养间"):
            conversation.ask(
                staff,
                {"question": "那有几笼？", "context": {**current["context"], "roomId": "other"}},
                database_path=self.path,
            )
        historical = conversation.ask(
            staff, {"question": "2026-10-30", "context": current["context"]}, database_path=self.path
        )
        self.assertEqual(historical["summary"]["groups"][0]["recordedAnimals"], 8)
        cages = conversation.ask(
            staff, {"question": "那有几笼？", "context": historical["context"]}, database_path=self.path
        )
        self.assertEqual(cages["context"], {**historical["context"], "countMetric": "cages"})
        self.assertEqual(cages["summary"]["groups"][0]["recordedCages"], 4)
        record = {"token": historical["results"][0]["reference"], "row": 1}
        selected = conversation.ask(staff, {"question": "这张表有几笼？", "record": record}, database_path=self.path)
        self.assertIn("截至 2026-10-30", selected["answer"])
        self.assertIn("已登记 4 笼", selected["answer"])
        with patch.object(conversation, "_plan", return_value={"record": {"countMetric": "animals"}}):
            selected = conversation.ask(
                staff, {"question": "换算成动物个体呢？", "record": record}, database_path=self.path
            )
        self.assertIn("已登记 8 只", selected["answer"])
        with self.assertRaisesRegex(PermissionError, "结算汇总授权"):
            conversation.ask(
                staff,
                {"question": "上个月呢", "context": {"kind": "feeding_fee", "person": "张三", "months": ["2026-10"]}},
                database_path=self.path,
            )

        # A save from an older client preserves the chosen data scope.
        previous = self.save(policy(mode="selected_users", users=[staff["id"]], version=preference["updatedAt"]))[
            "item"
        ]
        self.assertFalse(previous["allowAllData"])
        reopened = self.save(policy(version=previous["updatedAt"], all_data=True))["item"]
        self.assertTrue(reopened["allowAllData"])
        self.assertEqual(
            query.query_data(staff, READ_ROOMS, database_path=self.path)["rows"], [{"id": "assigned"}, {"id": "other"}]
        )

    def test_after_planning_policy_is_rechecked_for_queries_and_clarifications(self):
        for result in ({"queries": [READ_ROOMS]}, {"clarification": "要查哪个房间？"}):
            with self.subTest(result=result):
                current = self.read()["item"]

                def plan(*_, version=current["updatedAt"], result=result):
                    self.save(policy(False, version=version), OTHER_ADMIN)
                    return result

                with patch.object(conversation, "_plan", side_effect=plan):
                    with self.assertRaisesRegex(PermissionError, "已关闭"):
                        conversation.ask(
                            ADMIN, {"question": "房间列表"}, refresh_actor=lambda: ADMIN, database_path=self.path
                        )
                self.save(policy(version=self.read()["item"]["updatedAt"]))

    def test_rechecks_the_data_scope_after_model_planning(self):
        def plan(*_):
            self.save(policy(all_data=False))
            return {"queries": [{"dataset": "system_users", "select": ["displayName"]}]}

        with patch.object(conversation, "_plan", side_effect=plan), self.assertRaisesRegex(PermissionError, "数据集"):
            conversation.ask(
                ROOM_ADMIN, {"question": "列出站内账号"}, refresh_actor=lambda: ROOM_ADMIN, database_path=self.path
            )

    def test_restricted_catalog_includes_published_inspection_versions_and_excludes_drafts(self):
        with self.connect() as conn:
            conn.executemany(
                """INSERT INTO inspection_catalog_versions(version, source, status, imported_at, payload)
                   VALUES (?, 'test', ?, '2026-12-01', '{}')""",
                [(f"scope-{status}", status) for status in ("active", "history", "draft")],
            )
        self.save(policy(all_data=False))
        result = query.query_data(
            ROOM_ADMIN,
            {
                "dataset": "inspection_catalog_versions",
                "select": ["version"],
                "filters": [{"field": "version", "op": "contains", "value": "scope-"}],
            },
            database_path=self.path,
        )
        self.assertEqual(result["rows"], [{"version": "scope-active"}, {"version": "scope-history"}])

    def test_stream_flushes_progress_before_planning_and_reports_revoked_access(self):
        path = "/api/assistant/ask"
        handler = HandlerSupportMixin()
        handler.path = path
        handler.headers = {"Accept": "application/x-ndjson"}
        handler.require_user = Mock()
        handler.current_user = Mock()
        handler.require_user.return_value = handler.current_user.return_value = ADMIN
        handler.read_json_body = Mock(return_value={"question": "房间列表"})
        handler.send_response = Mock()
        handler.send_header = Mock()
        handler.end_headers = Mock()
        handler.send_json = Mock()
        handler.wfile = Mock()

        def events():
            return [json.loads(call.args[0]) for call in handler.wfile.write.call_args_list]

        def plan(*_):
            self.assertEqual([event["stage"] for event in events()], ["resolve_question", "plan_query"])
            self.assertEqual(handler.wfile.flush.call_count, 2)
            self.save(policy(False), OTHER_ADMIN)
            return {"queries": [READ_ROOMS]}

        with patch.object(query, "DB_PATH", self.path), patch.object(conversation, "_plan", side_effect=plan):
            self.assertTrue(API_ROUTER.handle("POST", path, handler))
            self.assertEqual(events()[-1]["type"], "error")
            self.assertEqual(events()[-1]["status"], 403)
            self.assertIn("已关闭", events()[-1]["message"])
            self.assertEqual(handler.wfile.flush.call_count, 3)
            handler.end_headers.assert_called_once()
            handler.send_json.assert_not_called()

            handler.wfile.reset_mock()
            handler.end_headers.reset_mock()
            self.assertTrue(API_ROUTER.handle("POST", path, handler))
            handler.wfile.write.assert_not_called()
            handler.end_headers.assert_not_called()
            self.assertEqual(handler.send_json.call_args.args[1], 403)

    def test_stream_disconnect_probe_does_not_consume_inbound_bytes(self):
        server, client = socket.socketpair()
        with server, client:
            stream = AskStream(Mock(connection=server))
            self.assertFalse(stream.cancelled())
            client.sendall(b"x")
            self.assertFalse(stream.cancelled())
            self.assertEqual(server.recv(1), b"x")
            client.close()
            self.assertTrue(stream.cancelled())

    def test_inactive_account_is_denied_in_the_read_snapshot_even_with_stale_session_data(self):
        def plan(*_):
            with self.connect() as conn:
                conn.execute("UPDATE users SET active = 0 WHERE id = ?", (ADMIN["id"],))
            return {"queries": [READ_ROOMS]}

        with patch.object(conversation, "_plan", side_effect=plan), self.assertRaises(PermissionError):
            conversation.ask(ADMIN, {"question": "房间列表"}, refresh_actor=lambda: ADMIN, database_path=self.path)

    def test_malformed_settings_fail_closed_without_planning(self):
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO assistant_settings VALUES ('default', ?, '2026-12-01T00:00:00+00:00')",
                ('{"enabled":false,"enabled":true,"accessMode":"all_admins","allowedUserIds":[]}',),
            )
        with self.assertRaises(settings.AssistantSettingsError):
            self.read()
        with patch.object(conversation, "_plan") as plan:
            with self.assertRaises(settings.AssistantSettingsError):
                conversation.ask(ADMIN, {"question": "房间列表"}, database_path=self.path)
            plan.assert_not_called()

    def test_settings_routes_allow_configuration_but_distinguish_permission_and_conflict(self):
        handler = HandlerSupportMixin()
        handler.path = SETTINGS_PATH
        handler.headers = {}
        handler.require_user = Mock(return_value=ROOM_ADMIN)
        handler.read_json_body = Mock(return_value=policy(False))
        handler.send_json = Mock()
        with patch("server_app.web.assistant_query.connect_db", side_effect=self.connect):
            for method in ("GET", "PUT"):
                self.assertTrue(API_ROUTER.handle(method, SETTINGS_PATH, handler))
                self.assertEqual(handler.send_json.call_args.args[1], 403)
            handler.read_json_body.assert_not_called()
            handler.require_user.return_value = ADMIN
            self.assertTrue(API_ROUTER.handle("PUT", SETTINGS_PATH, handler))
            self.assertFalse(handler.send_json.call_args.args[0]["canUse"])
            self.assertTrue(API_ROUTER.handle("GET", SETTINGS_PATH, handler))
            self.assertFalse(handler.send_json.call_args.args[0]["item"]["enabled"])
            self.assertTrue(API_ROUTER.handle("PUT", SETTINGS_PATH, handler))
            self.assertEqual(handler.send_json.call_args.args[1], 409)

    def test_ranked_date_details_retain_all_visible_ties_and_paging_access(self):
        with self.connect() as conn:
            conn.execute("UPDATE users SET room_ids = ? WHERE id = ?", ('["east"]', ROOM_ADMIN["id"]))
            for room in ("east", "west"):
                conn.execute("INSERT INTO rooms(id,name,payload) VALUES (?,?,?)", (room, room, "{}"))
            conn.executemany(
                "INSERT INTO placement_tasks(id,source_batch_id,source_receipt_id,target_room_id,planned_move_in_date,status,payload) "
                "VALUES (?, 'b', 'r', ?, ?, 'pending', '{}')",
                [
                    ("hidden", "west", "2026-12-03"),
                    ("earlier", "east", "2026-11-01"),
                    ("e1", "east", "2026-12-08"),
                    ("e2", "east", "2026-12-08"),
                    ("later", "east", "2027-01-02"),
                    ("blank", "east", ""),
                ],
            )
        self.save(policy(all_data=False))
        q = {"dataset": "placement_tasks", "select": ["id", "plannedMoveInDate"], "limit": 1}

        with (
            patch.object(conversation, "business_today", return_value=date(2026, 12, 3)),
            patch.object(conversation, "_plan", return_value={"queries": [q]}),
            patch.object(conversation, "_review", return_value={"status": "ok"}) as review,
        ):
            answer = conversation.ask(
                ROOM_ADMIN, {"question": "下一个计划进驻的任务是哪个？列出并列的任务编号。"}, database_path=self.path
            )
        page = answer["results"][0]
        self.assertIn("e1", answer["answer"])
        self.assertEqual(page["rows"], [{"id": "e1", "plannedMoveInDate": "2026-12-08"}])
        self.assertEqual(page["nextOffset"], 1)
        self.assertEqual(
            review.call_args.args[-1]["queries"][0]["extreme"], {"field": "plannedMoveInDate", "op": "min"}
        )
        following = {"token": page["page"]["token"], "offset": 1}
        next_page = query.query_page(ROOM_ADMIN, following, database_path=self.path)
        self.assertEqual(next_page["rows"], [{"id": "e2", "plannedMoveInDate": "2026-12-08"}])
        self.assertIsNone(next_page["nextOffset"])
        with self.connect() as conn:
            conn.execute("UPDATE users SET room_ids='[]' WHERE id=?", (ROOM_ADMIN["id"],))
        with self.assertRaises((PermissionError, paging.PageExpired)):
            query.query_page(ROOM_ADMIN, following, database_path=self.path)
        for bad in (
            {"field": "plannedMoveInDate", "op": "sum"},
            {"field": "id", "op": "min"},
            {"field": "bad", "op": "max"},
        ):
            with self.subTest(bad=bad), self.assertRaises(QueryError):
                query.Query({**q, "extreme": bad})


if __name__ == "__main__":
    unittest.main()
