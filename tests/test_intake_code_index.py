"""The indexed allocator must match global reservation semantics across writes."""

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from server_app.domains.intake.rules import (
    CAGE_CARD_QR_CAPACITY,
    is_cage_card_qr_id,
)
from server_app.domains.intake.rules import (
    encode_cage_card_sequence as code,
)
from server_app.domains.state.entity_mutations import ensure_intake_batch_card_qr_ids
from server_app.domains.state.intake_commands import _card_allocator
from server_app.persistence.intake_codes import ensure_schema
from server_app.repositories.intake_transactions import reserved_card_qr_ids
from server_app.shared import clean_text


class IntakeCodeIndexTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name) / "isolated.sqlite"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        for table in ("intake_batches", "placement_tasks", "occupancies"):
            self.db.execute(f"CREATE TABLE {table} (id TEXT PRIMARY KEY, payload TEXT)")
        self.db.execute("CREATE INDEX task_link ON placement_tasks(json_extract(payload,'$.sourceBatchId'))")
        self.write("intake_batches", "a", id="a", cards=[{"qrId": code(10)}, {"qrId": "ABCDEFGH"}])
        self.write("intake_batches", "b", id="b", cards=[None, {"qrId": code(3).lower()}, {"qrId": code(3)}])
        self.write("placement_tasks", "t", id="t", sourceBatchId="a", qrId=code(9))
        self.write("occupancies", "linked", placementTaskId="t", qrId=code(8))
        self.write("occupancies", "other", sourceBatchId="a", qrId="  " + code(7).lower())
        ensure_schema(self.db)
        self.db.commit()

    def write(self, table, key, **data):
        self.db.execute(f"INSERT OR REPLACE INTO {table} VALUES (?,?)", (key, json.dumps(data)))

    def compare(self, exclude, cards):
        full = {
            clean_text(value).upper() for value in reserved_card_qr_ids(self.db, exclude) if is_cage_card_qr_id(value)
        }
        original = {"id": exclude, "cards": [{"qrId": value} for value in cards], "finalCardCount": len(cards) + 2}
        expected = ensure_intake_batch_card_qr_ids({}, original, used_qr_ids=full)
        result = ensure_intake_batch_card_qr_ids({}, original, allocator=_card_allocator(self.db, exclude))
        self.assertEqual(result, expected)

    def test_refresh_only_changed_sources_replaces_deletes_and_relationships(self):
        self.db.execute("BEGIN IMMEDIATE")
        self.compare("a", [code(3), code(7), code(8), code(10), "ABCDEFGH", "invalid"])
        self.compare(None, [code(8), code(10), "abcdefgh"])
        self.db.execute("UPDATE placement_tasks SET payload=json_set(payload,'$.sourceBatchId','b')")
        self.write("intake_batches", "b", id="b", cards=[{"qrId": code(16)}])
        self.compare("a", [code(3), code(9), code(8), code(16)])
        self.db.execute("DELETE FROM intake_batches WHERE id='b'")
        self.db.execute(
            "UPDATE occupancies SET id='new',payload=json_set(payload,'$.qrId',?) WHERE id='other'", (code(4),)
        )
        self.compare(None, [code(7), code(4), code(16)])
        self.db.rollback()
        self.db.execute("BEGIN IMMEDIATE")
        self.compare("a", [code(3), code(4), code(7), code(16)])

    def test_external_commit_and_repair_do_not_rewrite_source(self):
        other = sqlite3.connect(self.path)
        self.addCleanup(other.close)
        other.execute(
            "UPDATE intake_batches SET payload=json_set(payload,'$.cards[0].qrId',?) WHERE id='a'", (code(99),)
        )
        other.commit()
        self.db.execute("BEGIN IMMEDIATE")
        self.assertEqual(_card_allocator(self.db, None).next(), code(100))
        self.db.execute("DROP TRIGGER intake_code_batch_delete")
        self.db.execute("DELETE FROM intake_batches WHERE id='a'")
        rows = self.db.execute("SELECT * FROM intake_batches").fetchall()
        for _ in range(2):
            ensure_schema(self.db)
            self.assertEqual(_card_allocator(self.db, None).next(), code(10))
            self.assertEqual(rows, self.db.execute("SELECT * FROM intake_batches").fetchall())

    def test_wrap_retains_codes_and_rejects_exhaustion_without_counting_legacy(self):
        self.write(
            "intake_batches", "wrap", id="wrap", cards=[{"qrId": code(CAGE_CARD_QR_CAPACITY)}, {"qrId": code(1)}]
        )
        self.compare(None, [code(1), code(3), "ABCDEFGH", code(2)])
        allocator = _card_allocator(self.db, None)
        self.assertTrue(allocator.has_capacity(CAGE_CARD_QR_CAPACITY - 7))
        self.assertFalse(allocator.has_capacity(CAGE_CARD_QR_CAPACITY - 6))
        self.assertEqual(allocator.next(), code(2))
        self.db.execute("DELETE FROM intake_batches WHERE id='wrap'")
        self.compare("a", [code(CAGE_CARD_QR_CAPACITY), code(1), code(2)])

    def test_retained_cards_only_probe_requested_codes_no_global_or_max_scan(self):
        self.db.execute("BEGIN IMMEDIATE")
        logs = []
        self.db.set_trace_callback(logs.append)
        batch = {"id": "a", "cards": [{"qrId": code(10)}], "finalCardCount": 1}
        result = ensure_intake_batch_card_qr_ids({}, batch, allocator=_card_allocator(self.db, "a"))
        self.db.set_trace_callback(None)
        self.assertEqual(result["cards"][0]["qrId"], code(10))
        self.assertFalse(any("FROM intake_batches" in sql or "SELECT sequence" in sql for sql in logs))
        select = next(sql for sql in logs if sql.startswith("SELECT code FROM intake_code_index"))
        steps = [r[3] for r in self.db.execute("EXPLAIN QUERY PLAN " + select)]
        self.assertTrue(any("idx_intake_code_value" in step for step in steps), steps)
        self.db.rollback()
        with self.assertRaisesRegex(RuntimeError, "写事务"):
            _card_allocator(self.db, None)

    def test_encoded_legacy_batch_is_indexed_and_remains_byte_identical(self):
        for encoding in ("utf-8", "utf-16", "utf-32"):
            raw = json.dumps({"id": "legacy", "cards": [{"qrId": code(45)}]}).encode(encoding)
            self.db.execute("INSERT OR REPLACE INTO intake_batches VALUES ('legacy',?)", (raw,))
            ensure_schema(self.db)
            self.assertEqual(_card_allocator(self.db, None).next(), code(46))
            self.assertEqual(_card_allocator(self.db, "legacy").next(), code(11))
            self.assertEqual(self.db.execute("SELECT payload FROM intake_batches WHERE id='legacy'").fetchone()[0], raw)
