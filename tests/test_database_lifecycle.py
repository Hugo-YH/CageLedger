import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from server_app import db
from server_app.persistence.bootstrap import initialize_legacy_schema
from server_app.shared.sqlite import ClosingConnection


class DatabaseLifecycleTests(unittest.TestCase):
    def test_legacy_table_rebuild_rolls_back_schema_and_rows_together(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "migration.sqlite"
            with sqlite3.connect(path, factory=ClosingConnection) as conn:
                conn.row_factory = sqlite3.Row
                conn.execute("""CREATE TABLE experiment_applications (
                    iacuc TEXT PRIMARY KEY, raw_iacuc TEXT, project TEXT, pi TEXT, owner TEXT, funding TEXT,
                    imported_at TEXT NOT NULL, payload TEXT NOT NULL)""")
                rows = [
                    ("Z2099001", "2026-12-09", '{"id":"plan-1","iacuc":"Z2099001"}'),
                    ("Z2099002", "2026-12-09", '{"id":"plan-2","iacuc":"Z2099002"}'),
                ]
                conn.executemany(
                    "INSERT INTO experiment_applications(iacuc, imported_at, payload) VALUES (?,?,?)", rows
                )
                conn.commit()
                schema = [tuple(row) for row in conn.execute("SELECT * FROM sqlite_schema ORDER BY name")]

                with patch("server_app.persistence.bootstrap.create_performance_indexes", side_effect=OSError("abort")):
                    with self.assertRaisesRegex(OSError, "abort"):
                        initialize_legacy_schema(conn)

                self.assertFalse(conn.in_transaction)
                with sqlite3.connect(path, factory=ClosingConnection) as reader:
                    self.assertEqual(reader.execute("SELECT * FROM sqlite_schema ORDER BY name").fetchall(), schema)
                    self.assertEqual(
                        reader.execute(
                            "SELECT iacuc, imported_at, payload FROM experiment_applications ORDER BY iacuc"
                        ).fetchall(),
                        rows,
                    )
                for _ in range(2):
                    initialize_legacy_schema(conn)
                    self.assertEqual(
                        [
                            tuple(row)
                            for row in conn.execute(
                                "SELECT id, iacuc, imported_at FROM experiment_applications ORDER BY id"
                            )
                        ],
                        [("plan-1", "Z2099001", "2026-12-09"), ("plan-2", "Z2099002", "2026-12-09")],
                    )
                    self.assertEqual(conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
                    self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_stranded_legacy_table_blocks_startup_without_changes(self):
        with sqlite3.connect(":memory:", factory=ClosingConnection) as conn:
            conn.row_factory = sqlite3.Row
            conn.execute("CREATE TABLE experiment_applications_legacy (iacuc TEXT PRIMARY KEY)")
            conn.execute("INSERT INTO experiment_applications_legacy VALUES ('Z2099001')")
            conn.commit()
            before = list(conn.iterdump())
            with self.assertRaisesRegex(RuntimeError, "experiment_applications_legacy"):
                initialize_legacy_schema(conn)
            self.assertFalse(conn.in_transaction)
            self.assertEqual(list(conn.iterdump()), before)

    def test_request_connection_commits_and_closes(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.sqlite"
            with patch.object(db, "DB_PATH", path), patch.object(db, "ensure_database_ready"):
                with db.connect_db() as conn:
                    conn.execute("CREATE TABLE items (value INTEGER)")
                    conn.execute("INSERT INTO items VALUES (7)")
                self.assert_closed(conn)
                with db.connect_db() as reader:
                    self.assertEqual(reader.execute("SELECT value FROM items").fetchone()[0], 7)

    def test_rolls_back_and_closes_on_error(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.sqlite"
            with self.assertRaisesRegex(ValueError, "abort"):
                with sqlite3.connect(path, factory=ClosingConnection) as conn:
                    conn.execute("CREATE TABLE items (value INTEGER)")
                    conn.execute("INSERT INTO items VALUES (7)")
                    raise ValueError("abort")
            self.assert_closed(conn)
            with sqlite3.connect(path, factory=ClosingConnection) as reader:
                self.assertEqual(reader.execute("SELECT COUNT(*) FROM items").fetchone()[0], 0)

    def test_nested_context_keeps_connection_available_to_owner(self):
        with sqlite3.connect(":memory:", factory=ClosingConnection) as conn:
            with conn:
                conn.execute("CREATE TABLE items (value INTEGER)")
                conn.execute("INSERT INTO items VALUES (7)")
            self.assertEqual(conn.execute("SELECT value FROM items").fetchone()[0], 7)
        self.assert_closed(conn)

    def test_commit_failure_still_closes(self):
        with self.assertRaises(sqlite3.IntegrityError):
            with sqlite3.connect(":memory:", factory=ClosingConnection) as conn:
                conn.execute("PRAGMA foreign_keys=ON")
                conn.execute("CREATE TABLE parent (id INTEGER PRIMARY KEY)")
                conn.execute(
                    "CREATE TABLE child (parent_id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)"
                )
                conn.execute("INSERT INTO child VALUES (1)")
        self.assert_closed(conn)

    def assert_closed(self, conn):
        with self.assertRaisesRegex(sqlite3.ProgrammingError, "closed"):
            conn.execute("SELECT 1")
