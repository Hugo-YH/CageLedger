"""Quantity-sheet answers use only verifiable balances in one matching month."""

import json
import sqlite3
import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import Mock, patch

from server_app.domains.assistant_query.animal_ledger import build_ledger_answer
from server_app.persistence.bootstrap import initialize_schema
from server_app.repositories.infrastructure import insert_room_record

TODAY = date(2026, 12, 15)


def entry(day, animals=None, *, item="row", **changes):
    return {"id": item, "date": day, "animalCount": animals, **changes}


class AnimalLedgerTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        with patch("server_app.persistence.bootstrap.ensure_seed_images"):
            initialize_schema(self.conn)
        self.room("rabbit", defaultSpecies="rabbit", defaultBillingItem="rabbit")
        self.room("mouse", defaultSpecies="mouse", defaultBillingItem="mouse_standard")

    def room(self, room, **configuration):
        insert_room_record(self.conn, {"id": room, "name": f"Room {room}", **configuration})

    def sheet(self, item, month, rows, *, pi="张三", iacuc="Z101", room="rabbit", **stored_fields):
        payload = {
            "id": item,
            "month": month,
            "iacuc": iacuc,
            "pi": pi,
            "roomId": room,
            "roomName": f"Room {room}",
            "initialAnimalCount": 0,
            "rows": rows,
            **stored_fields,
        }
        self.conn.execute(
            """INSERT INTO quantity_sheets(id,month,pi,iacuc,room_id,room_name,updated_at,payload)
               VALUES (?,?,?,?,?,?,?,?)""",
            (item, month, pi, iacuc, room, payload["roomName"], "v1", json.dumps(payload)),
        )

    def answer(self, *, person="张三", group=None, iacuc=None, species=None, ledger_period=None):
        self.conn.commit()
        self.conn.execute("PRAGMA query_only=ON")
        before = self.conn.total_changes
        scope = SimpleNamespace(person=person, group=group, iacuc=iacuc, species=species, ledger_period=ledger_period)
        result = build_ledger_answer(self.conn, scope, TODAY, Mock())
        self.assertEqual(self.conn.total_changes, before)
        return result

    def test_latest_matching_month_uses_each_raw_pi_group_and_recorded_dates(self):
        self.sheet("old-project", "2026-10", [entry("2026-10-31", 100)], iacuc="Z102")
        self.sheet(
            "recent",
            "2026-11",
            [entry("2026-11-04", 999), entry("2026-11-22", 12), entry("2026-11-28", notes="已核对")],
        )
        self.sheet("joint", "2026-11", [entry("2026-11-24", 8)], pi="张三、李四", iacuc="Z103")
        self.sheet("another-person", "2026-12", [entry("2026-12-12", 100)], pi="张三丰")
        self.sheet("not-yet", "2027-01", [entry("2027-01-02", 200)])
        result = self.answer()
        self.assertEqual(
            result["summary"]["period"],
            {"asOf": "2026-12-15", "month": "2026-11", "recordedThrough": "2026-11-24"},
        )
        self.assertEqual(result["summary"]["source"], "quantity_sheets")
        self.assertNotIn("target", result["summary"])
        self.assertEqual(
            result["results"][0]["targets"],
            [
                {"view": "billing-quantity-saved", "sheetId": "recent"},
                {"view": "billing-quantity-saved", "sheetId": "joint"},
            ],
        )
        self.assertEqual(self.answer(iacuc="Z102")["summary"]["target"]["sheetId"], "old-project")
        self.assertEqual(
            [(group["pi"], group["recordedAnimals"]) for group in result["summary"]["groups"]],
            [("张三", 12), ("张三、李四", 8)],
        )
        self.assertIn("各表最近一次登记结余的日期不同。", result["summary"]["notes"])
        self.assertEqual([row["iacuc"] for row in result["results"][0]["rows"]], ["Z101", "Z103"])
        self.assertEqual(self.answer(iacuc="Z102")["summary"]["period"]["month"], "2026-10")
        self.assertEqual(self.answer(group="张三、李四")["summary"]["groups"][0]["recordedAnimals"], 8)

    def test_explicit_zero_survives_and_missing_or_future_rows_do_not_inflate_amount(self):
        self.sheet(
            "zero",
            "2026-12",
            [
                entry("2026-12-02", 20),
                entry("2026-12-14", 0, item="row-2"),
                entry("2026-12-20", 100),
            ],
        )
        self.sheet(
            "unrecorded",
            "2026-12",
            [entry("2026-12-01", 55), entry("2026-12-06", addedCount=3, transferSourceSheetId="other")],
            iacuc="Z102",
        )
        self.sheet("placeholder", "2026-12", [], iacuc="Z103")
        result = self.answer()
        self.assertEqual(
            result["summary"]["groups"],
            [
                {
                    "pi": "张三",
                    "recordedAnimals": 0,
                    "recordedCages": None,
                    "activeCages": None,
                    "missingCages": None,
                    "recordCount": 3,
                    "missingCount": 2,
                    "missingCageCount": 3,
                }
            ],
        )
        self.assertEqual([row["recordedAnimals"] for row in result["results"][0]["rows"]], [0, None, None])
        self.assertEqual(result["summary"]["period"]["recordedThrough"], "2026-12-14")

    def test_details_use_stable_same_day_order_and_positive_legacy_opening_balance(self):
        self.sheet("day", "2026-12", [entry("2026-12-14", 13, item="b"), entry("2026-12-14", 3, item="a")])
        self.sheet("legacy-opening", "2026-12", [], iacuc="Z102", initialAnimalCount=7)
        rows = self.answer()["results"][0]["rows"]
        self.assertEqual(
            [(row["balanceDate"], row["recordedAnimals"]) for row in rows], [("2026-12-14", 13), ("2026-12-01", 7)]
        )
        self.assertEqual(rows[1]["note"], "月初登记结余")

    def test_two_cage_only_sheets_report_their_latest_balances_and_keep_animals_unknown(self):
        self.sheet(
            "first",
            "2026-11",
            [entry("2026-11-29", cageCount=3), entry("2026-11-01", cageCount=10)],
            openingAnimalReference={"date": "2026-10-31", "animalCount": 50},
        )
        self.sheet("second", "2026-11", [entry("2026-11-30", cageCount="5")], iacuc="Z102")
        reply = self.answer()
        (group,) = reply["summary"]["groups"]
        self.assertEqual((group["recordedCages"], group["missingCageCount"], group["recordCount"]), (8, 0, 2))
        self.assertEqual((group["recordedAnimals"], group["missingCount"]), (None, 2))
        self.assertEqual(reply["summary"]["period"]["recordedThrough"], "2026-11-30")
        details = reply["results"][0]
        self.assertEqual([row["recordedCages"] for row in details["rows"]], [3, 5])
        self.assertIn("recordedCages", [column["key"] for column in details["columns"]])

    def test_separate_dated_balances_zero_and_movements_obey_the_cutoff(self):
        self.sheet(
            "first",
            "2026-11",
            [
                entry("2026-11-29", 7),
                entry("2026-11-30", cageCount=12),
                entry("2026-11-21", cageCount=0),
            ],
        )
        self.sheet("second", "2026-11", [entry("2026-11-26", 4, addedCount=2)], iacuc="Z102", initialCageCount=6)
        group = self.answer(ledger_period="2026-11-20")["summary"]["groups"][0]
        self.assertEqual((group["recordedCages"], group["missingCageCount"]), (6, 1))
        reply = self.answer(ledger_period="2026-11-29")
        (group,) = reply["summary"]["groups"]
        self.assertEqual((group["recordedCages"], group["missingCageCount"], group["recordedAnimals"]), (0, 1, 11))
        first, second = reply["results"][0]["rows"]
        self.assertIn("笼数登记于 2026-11-21", first["note"])
        self.assertIsNone(second["recordedCages"])
        self.assertEqual(self.answer()["summary"]["groups"][0]["recordedCages"], 12)

    def test_duplicate_sheets_and_missing_room_are_unresolved_instead_of_double_counted(self):
        self.sheet("same-scope-a", "2026-12", [entry("2026-12-11", 6, cageCount=3)])
        self.sheet("same-scope-b", "2026-12", [entry("2026-12-12", 6, cageCount=3)])
        self.sheet("different-room", "2026-12", [entry("2026-12-10", 4, cageCount=2)], room="mouse")
        self.sheet("unassigned-transfer", "2026-12", [entry("2026-12-09", 9, cageCount=5)], room="")
        reply = self.answer()
        (group,) = reply["summary"]["groups"]
        self.assertEqual((group["recordedAnimals"], group["recordCount"], group["missingCount"]), (4, 4, 3))
        self.assertEqual((group["recordedCages"], group["missingCageCount"]), (2, 3))
        notes = [row["note"] for row in reply["results"][0]["rows"] if row["note"]]
        self.assertEqual(sum("有多张表" in note for note in notes), 2)
        self.assertIn("缺少 IACUC 或饲养间标识", notes)

    def test_species_uses_explicit_sheet_or_consistent_room_scope(self):
        self.room("unclear", defaultSpecies="rabbit", defaultBillingItem="dog")
        self.room("unclassified")
        self.room("profile-only", defaultBillingItem="rabbit")
        self.sheet("unknown-latest", "2026-12", [entry("2026-12-01", 200)], room="unclassified")
        self.sheet("mouse-latest", "2026-12", [entry("2026-12-05", 13)], room="mouse")
        self.sheet("conflicting", "2026-11", [entry("2026-11-25", 200)], room="unclear")
        self.sheet("room-config", "2026-11", [entry("2026-11-22", 7)])
        self.sheet("sheet-species", "2026-11", [entry("2026-11-25", 9)], room="mouse", species="兔")
        self.sheet("profile", "2026-11", [entry("2026-11-25", 3)], room="profile-only")
        reply = self.answer(species="rabbit")
        self.assertEqual(reply["summary"]["species"], "兔")
        self.assertEqual(reply["summary"]["period"]["month"], "2026-11")
        self.assertEqual(reply["summary"]["groups"][0]["recordedAnimals"], 19)
        self.assertTrue(any("2 张统计表" in note for note in reply["summary"]["notes"]))
        self.assertEqual(self.answer(species="mouse")["summary"]["groups"][0]["recordedAnimals"], 13)

    def test_no_match_has_no_month_no_target_and_no_zero_amount(self):
        self.sheet("other", "2026-12", [entry("2026-12-13", 0)], pi="张三丰")
        result = self.answer()
        self.assertEqual(result["summary"]["groups"], [])
        self.assertEqual(result["summary"]["period"], {"asOf": "2026-12-15"})
        self.assertNotIn("target", result["summary"])
        self.assertEqual(result["results"], [])
