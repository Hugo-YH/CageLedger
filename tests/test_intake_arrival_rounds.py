"""Quantity-only intake and distinct print runs on the production transaction path."""

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from server_app import composition
from server_app.domains.intake.read_service import print_data, statistics_data
from server_app.domains.intake.rules import legacy_cage_card_qr_id
from server_app.domains.state import intake_commands
from server_app.domains.state.entity_rules import validate_entity_references
from server_app.domains.state.projections import public_cage_card_payload
from server_app.persistence.bootstrap import initialize_schema
from server_app.repositories.audit_storage import read_payload
from server_app.repositories.cage_transactions import read_cage_context
from server_app.repositories.infrastructure import insert_room_record
from server_app.shared.concurrency import StaleWriteError
from server_app.shared.sqlite import ClosingConnection


class ArrivalRoundsTests(unittest.TestCase):
    actor = {"id": "admin", "username": "admin", "displayName": "管理员", "role": "admin", "roomIds": []}

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        with self.connect() as conn:
            initialize_schema(conn)
            insert_room_record(conn, {"id": "room-a", "name": "8014"})
            conn.commit()
        self.enterContext(patch.object(intake_commands, "connect_db", self.connect))
        self.batch = self.create("rounds-a")

    def connect(self):
        conn = sqlite3.connect(Path(self.directory.name) / "test.sqlite", factory=ClosingConnection)
        conn.row_factory = sqlite3.Row
        return conn

    def create(self, identity):
        item = {
            "id": identity,
            "batchNo": identity,
            "intakePurpose": "housing",
            "status": "pending_print",
            "iacuc": "Z2026001",
            "pi": "甲",
            "owner": "乙",
            "roomName": "8014",
            "supplier": "合成供应商",
            "quantity": 100,
            "finalCardCount": 20,
            "suggestedAnimalsPerCage": 5,
            "species": "mouse",
            "intakeDate": "2026-12-01",
            "cards": [],
        }
        saved = composition.write_intake_batch_entity_state(
            "POST", None, {"item": item}, self.actor, {"id_prefix": "batch"}
        )[0]["item"]
        return self.mark(saved)

    def request(self, batch):
        return {"ids": [batch["id"]], "expectedVersions": {batch["id"]: batch["updatedAt"]}}

    def mark(self, batch):
        return composition.persist_intake_batches_mark_printed(self.request(batch), self.actor)["items"][0]

    def read_print(self, batch):
        with self.connect() as conn:
            return print_data(conn, self.actor, self.request(batch))["items"][0]

    def receive(self, batch, quantity, actor=None):
        identity = batch["id"]
        body = {
            **self.request(batch),
            "actualReceiptDates": {identity: "2026-12-02"},
            "arrivals": {identity: {"actualQuantity": quantity}},
        }
        response = composition.persist_intake_receipt_confirmations(body, actor or self.actor)
        self.assertEqual(response["tasks"], [])
        return response["batches"][0]

    def revert(self, batch, action="receipt"):
        return intake_commands.persist_intake_batch_status_reversal(
            {**self.request(batch), "action": action}, self.actor
        )["items"][0]

    def test_three_deliveries_fresh_ids_per_issue_and_same_day_audit(self):
        codes = set()
        batch = self.batch
        for current, expected_cards, arrived in [(100, 20, 37), (63, 13, 50), (13, 3, 13)]:
            with self.subTest(current=current):
                projection = self.read_print(batch)
                self.assertEqual(projection, self.read_print(batch))
                self.assertEqual((projection["quantity"], projection["finalCardCount"]), (current, expected_cards))
                issued = {card["qrId"] for card in projection["cards"]}
                self.assertEqual(len(issued), expected_cards)
                self.assertFalse(codes & issued)
                codes.update(issued)
                if current != 100:
                    self.assertEqual(projection["cards"][-1]["suggestedQuantity"], "")
                    batch = self.mark(batch)
                old = batch
                batch = self.receive(batch, arrived)
                self.assertEqual(batch["quantity"], 100)
                self.assertNotIn("usedCardCount", batch["receipts"][-1])
                self.assertNotIn("cardCount", batch["receipts"][-1])
                with self.connect() as conn:
                    summary = statistics_data(conn, self.actor, self.request(batch))["items"][0]
                    self.assertEqual((summary["quantity"], summary["finalCardCount"]), (100, 20))
                self.assertEqual(batch["remainingQuantity"], current - arrived)
                self.assertEqual(batch["status"], "pending_print" if current > arrived else "received")
                with self.assertRaises(StaleWriteError):
                    self.receive(old, arrived)
        self.assertEqual(len(codes), 36)
        self.assertNotIn("confirmedCardCount", batch)
        self.assertEqual(batch["finalCardCount"], 20)
        self.assertEqual([r["actualQuantity"] for r in batch["receipts"]], [37, 50, 13])
        self.assertEqual(len({r["id"] for r in batch["receipts"]}), 3)
        self.assertEqual(batch["intakeDate"], "2026-12-01")
        with self.connect() as conn:
            for code in codes:
                self.assertEqual(public_cage_card_payload(conn, code)["item"]["batchNo"], batch["batchNo"])
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM placement_tasks").fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM occupancies").fetchone()[0], 0)
            row = conn.execute(
                "SELECT id FROM audit_events WHERE entity_id=? ORDER BY rowid DESC LIMIT 1", (batch["id"],)
            ).fetchone()
            audit = json.loads(read_payload(conn, row["id"]))
            self.assertEqual(audit["before"]["receivedQuantity"], 87)
            self.assertEqual(audit["after"]["receivedQuantity"], 100)
        undone = self.revert(batch)
        self.assertEqual(self.read_print(undone)["cards"], projection["cards"])
        self.assertEqual(undone["remainingQuantity"], 13)

    def test_historical_scans_do_not_claim_individual_usage_or_invent_legacy_aliases(self):
        partial = self.receive(self.batch, 37)
        with self.connect() as conn:
            previous = public_cage_card_payload(conn, self.batch["cards"][5]["qrId"])["item"]
            self.assertIn("未逐张确认", previous["statusLabel"])
            self.assertEqual(
                public_cage_card_payload(conn, legacy_cage_card_qr_id(self.batch, 5))["item"]["batchNo"],
                self.batch["batchNo"],
            )
            with self.assertRaises(LookupError):
                public_cage_card_payload(conn, legacy_cage_card_qr_id(self.batch, 21))
            tail = public_cage_card_payload(conn, partial["cards"][-1]["qrId"])["item"]
            self.assertEqual((tail["statusLabel"], tail["animalCount"]), ("未打印", ""))
            proposal = {"sourceBatchId": partial["id"]}
            for collection in ("placementTasks", "occupancies"):
                state = read_cage_context(conn, collection, None, proposal)
                with self.assertRaisesRegex(ValueError, "分次接收尚未收齐"):
                    validate_entity_references(state, collection, proposal)
        self.revert(partial)
        with self.connect() as conn:
            self.assertIn("已撤回", public_cage_card_payload(conn, partial["cards"][-1]["qrId"])["item"]["statusLabel"])

    def test_scope_validation_old_clients_and_undo(self):
        original = self.read_print(self.batch)["cards"]
        for quantity in (101, False, True, 0, -1, 2.5, "37", None):
            with self.subTest(quantity=quantity), self.assertRaises(ValueError):
                self.receive(self.batch, quantity)
        manager = {**self.actor, "role": "room_admin", "roomIds": ["other"]}
        with self.assertRaises(PermissionError):
            self.receive(self.batch, 37, manager)
        first = self.receive(self.batch, 37, {**manager, "roomIds": ["room-a"]})
        with self.assertRaises(StaleWriteError):
            self.mark(self.batch)
        with self.assertRaises(ValueError):
            self.receive(first, 50)
        second = self.mark(first)
        with self.assertRaisesRegex(ValueError, "不能超过剩余只数"):
            self.receive(second, 64)
        with self.assertRaises(ValueError):
            composition.persist_intake_receipt_confirmations(self.request(second), self.actor)
        with self.assertRaises(ValueError):
            composition.persist_intake_receipt_confirmation(
                second["id"], {"actualReceiptDate": "2026-12-02", "cardCount": 3}, self.actor
            )
        for method in ("PUT", "DELETE"):
            with self.assertRaises(ValueError):
                composition.write_intake_batch_entity_state(
                    method, first["id"], {"item": self.batch}, self.actor, {"id_prefix": "batch"}
                )
        second = self.revert(second, "print")
        self.assertEqual(second["receivedQuantity"], 37)
        restored = self.revert(second)
        self.assertEqual(restored["receipts"], [])
        self.assertEqual(self.read_print(restored)["cards"], original)
        again = self.receive(restored, 37)
        self.assertFalse({c["qrId"] for c in self.read_print(again)["cards"]} & {c["qrId"] for c in first["cards"]})

    def test_multi_batch_atomic_validation_and_distinct_codes(self):
        other = self.create("rounds-b")
        ids = [self.batch["id"], other["id"]]
        body = {
            "ids": ids,
            "actualReceiptDates": dict.fromkeys(ids, "2026-12-02"),
            "expectedVersions": {row["id"]: row["updatedAt"] for row in (self.batch, other)},
            "arrivals": {identity: {"actualQuantity": 37} for identity in ids},
        }
        body["arrivals"][ids[1]]["actualQuantity"] = 101
        with self.assertRaises(ValueError):
            composition.persist_intake_receipt_confirmations(body, self.actor)
        for batch in (self.batch, other):
            self.assertEqual(self.read_print(batch)["finalCardCount"], 20)
        body["arrivals"][ids[1]]["actualQuantity"] = 37
        response = composition.persist_intake_receipt_confirmations(body, self.actor)
        self.assertEqual(len({c["qrId"] for batch in response["batches"] for c in batch["cards"]}), 66)
