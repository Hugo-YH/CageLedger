"""Assistant policy is versioned independently and enforced at every read boundary."""

import json
import sqlite3
import tempfile
import unittest
from contextlib import closing, contextmanager
from pathlib import Path
from unittest.mock import Mock, patch

from server_app.domains.assistant_query import conversation, query, settings
from server_app.domains.assistant_query.model import QueryError
from server_app.persistence.bootstrap import initialize_schema
from server_app.repositories.payload import read_updated_at, set_setting
from server_app.shared.concurrency import StaleWriteError
from server_app.web.handler_support import HandlerSupportMixin
from server_app.web.router_registry import API_ROUTER

ADMIN = {"id": "admin-a", "role": "admin", "active": True}
OTHER_ADMIN = {"id": "admin-b", "role": "admin", "active": True}
ROOM_ADMIN = {"id": "room-admin", "role": "room_admin", "active": True}
READ_ROOMS = {"dataset": "rooms", "select": ["id"]}
SETTINGS_PATH = "/api/assistant/settings"


def policy(enabled=True, *, mode="all_admins", users=(), version=None):
    return {"enabled": enabled, "accessMode": mode, "allowedUserIds": list(users), "expectedUpdatedAt": version}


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
                    "item": {"enabled": True, "accessMode": "all_admins", "allowedUserIds": [], "updatedAt": None},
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


if __name__ == "__main__":
    unittest.main()
