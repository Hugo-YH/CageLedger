import json
import sqlite3
import unittest

from server_app.domains.quantity.opening_balance import previous_month_opening_balance


class QuantityOpeningBalanceTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.execute(
            "CREATE TABLE quantity_sheets (id TEXT PRIMARY KEY, month TEXT, iacuc TEXT, room_id TEXT, payload TEXT)"
        )

    def add_sheet(self, sheet_id, month, rows, *, iacuc="Z2026001", room_id="room-a", **fields):
        self.conn.execute(
            "INSERT INTO quantity_sheets VALUES (?, ?, ?, ?, ?)",
            (sheet_id, month, iacuc, room_id, json.dumps({"id": sheet_id, "month": month, "rows": rows, **fields})),
        )

    def balance(self, month="2027-01", iacuc="Z2026001", room_id="room-a"):
        return previous_month_opening_balance(self.conn, month, iacuc, room_id)

    def test_carries_last_recorded_zero_from_exact_room_and_previous_calendar_month(self):
        self.add_sheet("older", "2026-11", [{"date": "2026-11-30", "cageCount": 99}])
        self.add_sheet("other-room", "2026-12", [{"date": "2026-12-31", "cageCount": 88}], room_id="room-b")
        self.add_sheet(
            "prior",
            "2026-12",
            [
                {"id": "b", "date": "2026-12-28", "animalCount": 0, "cageCount": 0},
                {"id": "a", "date": "2026-12-28", "animalCount": 20, "cageCount": 4},
                {"id": "empty", "date": "2026-12-31", "addedCount": 0},
            ],
            iacuc="z2026001（原）",
        )
        self.assertEqual(self.balance(), {"date": "2026-12-28", "animalCount": 0, "cageCount": 0})

    def test_leaves_ambiguous_or_already_started_scope_empty(self):
        self.add_sheet("older", "2026-11", [{"date": "2026-11-30", "cageCount": 6}])
        self.assertIsNone(self.balance())
        self.add_sheet("previous", "2026-12", [{"date": "2026-12-31", "cageCount": 7}])
        self.add_sheet("duplicate", "2026-12", [{"date": "2026-12-31", "cageCount": 9}])
        self.assertIsNone(self.balance())
        self.conn.execute("DELETE FROM quantity_sheets WHERE id = 'duplicate'")
        self.add_sheet("current", "2027-01", [{"date": "2027-01-01", "cageCount": 3}])
        self.assertIsNone(self.balance())

    def test_uses_saved_transfer_once_and_leaves_unrecorded_cages_empty(self):
        self.add_sheet(
            "previous",
            "2026-12",
            [
                {"date": "2026-12-15", "animalCount": 8, "cageCount": 3},
                {"date": "2026-12-22", "addedCount": 3, "transferSourceSheetId": "source"},
                {"date": "2026-12-31", "removedCount": 1},
            ],
            billingUnit="animal_day",
        )
        self.assertEqual(self.balance(), {"date": "2026-12-31", "animalCount": 10, "cageCount": None})

    def test_cage_only_movements_do_not_create_animal_counts(self):
        self.add_sheet(
            "previous",
            "2026-12",
            [
                {"date": "2026-12-15", "animalCount": 20, "cageCount": 5},
                {"date": "2026-12-31", "removedCount": 1, "cageCount": 4},
            ],
            billingUnit="cage_day",
        )
        self.assertEqual(self.balance(), {"date": "2026-12-31", "animalCount": None, "cageCount": 4})

    def test_default_zero_or_invalid_record_is_not_used(self):
        self.add_sheet("empty", "2026-12", [], initialAnimalCount=0, initialCageCount=0)
        self.assertIsNone(self.balance())
        self.add_sheet("invalid", "2027-01", [{"date": "2027-02-01", "cageCount": 4}], room_id="other")
        self.assertIsNone(self.balance("2027-02", room_id="other"))
        with self.assertRaisesRegex(ValueError, "YYYY-MM"):
            self.balance("2027-13")
