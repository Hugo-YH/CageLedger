import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from server_app import db
from server_app.cache import invalidate_data_cache_prefixes
from server_app.domains.administration.auth import hash_token, session_account, user_from_token
from server_app.performance import request_stages, request_timings
from server_app.web.handler_support import HandlerSupportMixin
from server_app.web.server import BoundedThreadingHTTPServer, list_database


class AccountConnectionTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "isolated.sqlite"
        self.enterContext(patch.object(db, "DB_PATH", self.path))
        self.enterContext(patch.object(db, "ensure_database_ready"))
        self.populate()
        self.owner = db.AccountConnections()
        self.addCleanup(self.owner.close)

    def populate(self):
        with db.connect_db() as conn:
            conn.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE users(id TEXT PRIMARY KEY,username,display_name,phone,role,room_ids,
                    billing_lock_allowed,active,updated_at);
                INSERT INTO users VALUES ('a','first','First','','admin','[]',1,1,'now');
                INSERT INTO users VALUES ('b','second','Second','','room_admin','["one"]',0,1,'now');
                CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id,expires_at);
                CREATE TABLE release_announcement_acknowledgements(user_id,version,PRIMARY KEY(user_id,version));
                INSERT INTO release_announcement_acknowledgements VALUES('a','2'),('a','1'),('b','3');
            """)
            conn.executemany("INSERT INTO sessions VALUES(?,?,'2999-01-01')", [(hash_token(x), x) for x in ("a", "b")])

    def test_connection_initialization_is_timed_only_for_new_handles(self):
        with request_stages(), self.owner.borrow():
            self.assertIn("database.connect", request_timings()["stageMs"])
        with request_stages(), self.owner.borrow():
            self.assertNotIn("database.connect", request_timings().get("stageMs", {}))

    def test_list_handles_are_read_only_bounded_and_do_not_retain_sessions_or_snapshots(self):
        server = BoundedThreadingHTTPServer(("127.0.0.1", 0), object)
        self.addCleanup(server.server_close)
        handler = type("Handler", (), {"server": server})()
        with list_database(handler, self.fail) as first:
            self.assertEqual(first.execute("PRAGMA query_only").fetchone()[0], 1)
            self.assertLessEqual(abs(first.execute("PRAGMA cache_size").fetchone()[0]), 4096)
            first.execute("BEGIN")
            self.assertEqual(user_from_token(first, "a")["role"], "admin")
            with server.account_connections.borrow() as writer:
                self.assertIsNot(writer, first)
                writer.execute("UPDATE users SET role='room_admin' WHERE id='a'")
                writer.commit()
            self.assertEqual(user_from_token(first, "a")["role"], "admin")
            with self.assertRaises(sqlite3.OperationalError):
                first.execute("DELETE FROM users")
        with list_database(handler, self.fail) as second:
            self.assertIs(second, first)
            self.assertFalse(second.in_transaction)
            self.assertEqual(user_from_token(second, "a")["role"], "room_admin")
        server.server_close()
        with self.assertRaises(sqlite3.ProgrammingError):
            first.execute("SELECT 1")

    def test_reused_intake_list_rechecks_session_and_refreshes_quarantine_on_a_summary_hit(self):
        class Handler(HandlerSupportMixin):
            path = "/api/intake-batches?view=summary"

            def list_filters(self):
                return {"limit": 20, "offset": 0}

            def session_token(self):
                return "a"

            def send_json(self, response, status=200):
                self.result, self.status = response, status

        self.addCleanup(invalidate_data_cache_prefixes, "intake_batches::")
        handler = Handler()
        handler.server = BoundedThreadingHTTPServer(("127.0.0.1", 0), object)
        self.addCleanup(handler.server.server_close)
        with db.connect_db() as writer:
            writer.executescript("""
                CREATE TABLE intake_batches (id, batch_no, intake_date, updated_at, payload);
                INSERT INTO intake_batches VALUES ('i','1','2026-11-01','v1','{"id":"i","status":"received"}');
                CREATE TABLE quarantine_batches (id, payload, updated_at);
            """)
        with request_stages():
            handler.send_entity_list("intake_batches")
            self.assertEqual(handler.result["items"][0]["quarantineStatus"], "待检疫")
            self.assertIn("database.connect", request_timings()["stageMs"])
        with db.connect_db() as writer:
            writer.execute("""INSERT INTO quarantine_batches VALUES
                ('q','{"id":"q","name":"Q","sources":[{"intakeId":"i"}]}','v2')""")
        with request_stages():
            handler.send_entity_list("intake_batches")
            self.assertEqual(handler.result["items"][0]["quarantineStatus"], "检疫中")
            self.assertNotIn("database.connect", request_timings()["stageMs"])
            self.assertIn("intake_list.quarantine", request_timings()["stageMs"])
            self.assertGreater(request_timings()["cacheHits"], 0)
        with db.connect_db() as writer:
            writer.execute("DELETE FROM sessions WHERE user_id='a'")
        with request_stages():
            handler.send_entity_list("intake_batches")
            self.assertEqual(handler.status, 401)
            self.assertNotIn("items", handler.result)
            self.assertNotIn("intake_list.quarantine", request_timings().get("stageMs", {}))

    def test_audit_count_details_and_session_use_one_fresh_read_snapshot_per_page(self):
        class Handler(HandlerSupportMixin):
            def session_token(self):
                return "a"

            def list_filters(self, **defaults):
                return {"limit": 20, "offset": 0}

            def send_json(self, response, status=200):
                self.result, self.status = response, status

        handler = Handler()
        handler.server = BoundedThreadingHTTPServer(("127.0.0.1", 0), object)
        self.addCleanup(handler.server.server_close)
        with db.connect_db() as writer:
            writer.executescript("""
                CREATE TABLE audit_events (id TEXT PRIMARY KEY, at TEXT, payload TEXT);
                INSERT INTO audit_events VALUES ('one', '1', '{"id":"one"}');
            """)
        writes = []

        def insert_between_count_and_page(sql):
            if not sql.startswith("SELECT id,payload FROM audit_events") or writes:
                return
            with db.connect_db() as writer:
                writer.execute("""INSERT INTO audit_events VALUES ('two', '2', '{"id":"two"}')""")
            writes.append(True)

        with list_database(handler, self.fail) as reader:
            reader.set_trace_callback(insert_between_count_and_page)
        handler.send_entity_list("audit_events")
        self.assertEqual(writes, [True])
        self.assertEqual(handler.result["page"]["total"], 1)
        self.assertEqual(handler.result["items"], [{"id": "one"}])
        with list_database(handler, self.fail) as reader:
            self.assertFalse(reader.in_transaction)
            reader.set_trace_callback(None)
        with request_stages():
            handler.send_entity_list("audit_events")
            self.assertNotIn("database.connect", request_timings().get("stageMs", {}))
        self.assertEqual(handler.result["page"]["total"], 2)
        self.assertEqual(handler.result["items"], [{"id": "two"}, {"id": "one"}])
        with db.connect_db() as writer:
            writer.execute("DELETE FROM sessions WHERE user_id='a'")
        handler.send_entity_list("audit_events")
        self.assertEqual(handler.status, 401)
        self.assertNotIn("items", handler.result)

    def test_overlapping_list_requests_use_distinct_handles_and_discard_errors(self):
        owner = db.ListReadConnections()
        self.addCleanup(owner.close)

        def query():
            with owner.borrow() as other:
                return other, other.execute("PRAGMA query_only").fetchone()[0]

        with ThreadPoolExecutor(max_workers=1) as pool, owner.borrow() as first:
            other, readonly = pool.submit(query).result(timeout=3)
            self.assertIsNot(first, other)
            self.assertEqual(readonly, 1)
        with self.assertRaises(sqlite3.ProgrammingError):
            first.execute("SELECT 1")
        with self.assertRaises(sqlite3.OperationalError), owner.borrow() as reused:
            self.assertIs(reused, other)
            reused.execute("DELETE FROM sessions")
        with self.assertRaises(sqlite3.ProgrammingError):
            other.execute("SELECT 1")

    def test_reuse_revalidates_identity_policy_expiry_and_login_state(self):
        with self.owner.borrow() as first:
            first.execute("BEGIN")
            actor, history = session_account(first, "a", include_announcements=True)
            self.assertEqual(actor["role"], "admin")
            self.assertEqual(history, {"acknowledgedVersions": ["1", "2"]})
            with db.connect_db() as writer:
                writer.execute("UPDATE users SET role='room_admin',room_ids='[\"new\"]' WHERE id='a'")
                writer.execute("UPDATE sessions SET expires_at='2000-01-01' WHERE user_id='b'")
            self.assertEqual(user_from_token(first, "a")["role"], "admin")
        with self.owner.borrow() as again:
            self.assertIs(first, again)
            self.assertFalse(again.in_transaction)
            self.assertEqual(user_from_token(again, "a")["roomIds"], ["new"])
            self.assertIsNone(user_from_token(again, "b"))
            self.assertEqual(session_account(again, "missing", include_announcements=True), (None, None))
        with db.connect_db() as writer:
            writer.execute("UPDATE users SET active=0 WHERE id='a'")
            writer.execute("DELETE FROM sessions WHERE user_id='b'")
        with self.owner.borrow() as again:
            self.assertIsNone(user_from_token(again, "a"))
            self.assertIsNone(user_from_token(again, "b"))

    def test_concurrent_workers_do_not_share_a_transaction_and_only_one_idle_handle_survives(self):
        def read():
            with self.owner.borrow() as other:
                actor, history = session_account(other, "b", include_announcements=True)
                return other, actor["id"], history

        with ThreadPoolExecutor(max_workers=1) as pool:
            with self.owner.borrow() as first:
                first.execute("DELETE FROM sessions")
                borrowed, identity, history = pool.submit(read).result(timeout=3)
                self.assertIsNot(first, borrowed)
                self.assertEqual((identity, history), ("b", {"acknowledgedVersions": ["3"]}))
            with self.assertRaises(sqlite3.ProgrammingError):
                first.execute("SELECT 1")
            with self.owner.borrow() as reused:
                self.assertIs(reused, borrowed)
                self.assertEqual(user_from_token(reused, "a")["id"], "a")
        self.owner.close()
        with self.assertRaises(sqlite3.ProgrammingError):
            borrowed.execute("SELECT 1")

    def test_exception_discards_connection_and_rolls_back_incomplete_login(self):
        with self.assertRaisesRegex(RuntimeError, "audit failure"):
            with self.owner.borrow() as failed:
                failed.execute("INSERT INTO sessions VALUES(?,?,?)", (hash_token("bad"), "a", "2999"))
                raise RuntimeError("audit failure")
        with self.assertRaises(sqlite3.ProgrammingError):
            failed.execute("SELECT 1")
        with self.owner.borrow() as clean:
            self.assertIsNone(user_from_token(clean, "bad"))
            self.assertFalse(clean.in_transaction)

    def test_new_database_and_shutdown_discard_old_and_checked_out_handles(self):
        with self.owner.borrow() as first:
            self.assertIsNotNone(user_from_token(first, "a"))
        with patch.object(db, "DB_PATH", self.path.with_name("other.sqlite")):
            self.populate()
            with db.connect_db() as writer:
                writer.execute("DELETE FROM sessions")
            with self.owner.borrow() as switched:
                self.assertIsNot(switched, first)
                self.assertIsNone(user_from_token(switched, "a"))
            with self.assertRaises(sqlite3.ProgrammingError):
                first.execute("SELECT 1")
        server = BoundedThreadingHTTPServer(("127.0.0.1", 0), object)
        self.addCleanup(server.server_close)
        with server.account_connections.borrow() as busy:
            server.server_close()
            self.assertEqual(busy.execute("SELECT 1").fetchone()[0], 1)
        with self.assertRaises(sqlite3.ProgrammingError):
            busy.execute("SELECT 1")
