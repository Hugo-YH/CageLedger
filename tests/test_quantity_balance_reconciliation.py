import sqlite3
import unittest

from server_app.domains.billing.custom_billing import resolve_quantity_sheet_daily_counts
from server_app.domains.billing.statements import quantity_sheet_statement_lines
from server_app.domains.quantity.application import quantity_sheet_db_values, save_quantity_sheet
from server_app.domains.quantity.opening_balance import previous_month_opening_balance
from server_app.legacy import initialize_schema
from server_app.pdf.quantity_document import quantity_sheet_pages
from server_app.repositories.quantity_sheets import get_quantity_sheet_for_write, update_quantity_sheet

MONTH = "2026-10"
DAY = "2026-10-12"
ACTOR = {"id": "quantity-balance-admin", "username": "admin", "displayName": "结余核对", "role": "admin"}


class QuantityBalanceReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        initialize_schema(self.conn)
        self.conn.commit()

    def sheet(self, identity, iacuc, **fields):
        return {"id": identity, "iacuc": iacuc, "month": MONTH, "pi": "测试PI", "rows": [], **fields}

    def save(self, sheet):
        prior = get_quantity_sheet_for_write(self.conn, sheet["id"])
        with self.conn:
            save_quantity_sheet(
                self.conn, {"sheet": sheet, "expectedUpdatedAt": prior["updatedAt"] if prior else ""}, ACTOR
            )
        return get_quantity_sheet_for_write(self.conn, sheet["id"])

    def balances(self, *sheets):
        return resolve_quantity_sheet_daily_counts(sheets, {})

    def test_cage_only_opening_is_a_saved_reference_not_a_count(self):
        def save_prior(animals):
            return self.save(
                self.sheet(
                    "prior",
                    "Z2026001",
                    month="2026-09",
                    roomId="room-a",
                    animalDetailEnabled=True,
                    rows=[{"date": "2026-09-30", "animalCount": animals, "cageCount": 4}],
                )
            )

        save_prior(18)
        sheet = self.save(
            self.sheet(
                "current",
                "Z2026001",
                roomId="room-a",
                rows=[{"date": "2026-10-01", "cageCount": 4}],
            )
        )
        reference = {"date": "2026-09-30", "animalCount": 18}
        self.assertEqual(sheet["openingAnimalReference"], reference)
        self.assertFalse(sheet["animalDetailEnabled"])
        self.assertIsNone(sheet["rows"][0]["animalCount"])
        self.assertIsNone(quantity_sheet_pages(sheet)[0][0]["animalCount"])
        lines = quantity_sheet_statement_lines([sheet], 0, [{"id": "room-a"}])
        self.assertEqual([(line["animalCount"], line["cageCount"]) for line in lines], [(0, 4)] * 31)
        carry = previous_month_opening_balance(self.conn, "2026-11", sheet["iacuc"], sheet["roomId"])
        self.assertEqual(carry, {"date": "2026-10-01", "animalCount": None, "cageCount": 4})

        save_prior(99)
        sheet["openingAnimalReference"]["animalCount"] = 999
        sheet["rows"][0]["cageCount"] = 5
        saved = self.save(sheet)
        self.assertEqual(saved["openingAnimalReference"], reference)
        saved["animalDetailEnabled"] = True
        saved["rows"][0]["animalCount"] = 17
        detailed = self.save(saved)
        self.assertNotIn("openingAnimalReference", detailed)
        self.assertEqual(detailed["rows"][0]["animalCount"], 17)
        self.assertEqual(detailed["rows"][0]["cageCount"], 5)

    def test_cage_only_opening_distinguishes_missing_zero_and_scope_changes(self):
        for index, animals in enumerate((None, 0)):
            iacuc = f"Z202602{index}"
            self.save(
                self.sheet(
                    f"prev-{index}",
                    iacuc,
                    month="2026-09",
                    roomId="room-a",
                    animalDetailEnabled=animals is not None,
                    rows=[{"date": "2026-09-30", "animalCount": animals, "cageCount": 4}],
                )
            )
            current = self.save(
                self.sheet(
                    f"current-{index}",
                    iacuc,
                    roomId="room-a",
                    openingAnimalReference={"date": "2026-09-30", "animalCount": 999},
                    rows=[{"date": "2026-10-01", "cageCount": 4}],
                )
            )
            if animals is None:
                self.assertNotIn("openingAnimalReference", current)
            else:
                self.assertEqual(current["openingAnimalReference"]["animalCount"], 0)
                current["roomId"] = "room-b"
                self.assertNotIn("openingAnimalReference", self.save(current))

    def test_standalone_mirror_is_charged_once_and_missing_legacy_side_is_inferred(self):
        target_before = self.save(self.sheet("target", "Z2026002", roomId="external"))
        source = self.save(
            self.sheet(
                "source",
                "Z2026001",
                roomId="internal",
                initialCageCount=10,
                rows=[{"id": "out", "date": DAY, "removedCount": 3, "cageCount": 7, "transferOutToIacuc": "Z2026002"}],
            )
        )
        target = get_quantity_sheet_for_write(self.conn, "target")
        self.assertEqual(target["rows"][0]["transferSourceSheetId"], "source")
        rooms = [{"id": "internal"}, {"id": "external", "defaultCustomerType": "external"}]
        line = quantity_sheet_statement_lines([source, target], 0, rooms)[11]
        self.assertEqual([item["cageCount"] for item in line["iacucBreakdown"]], [7, 3])
        self.assertEqual(line["amount"], 72)
        self.assertEqual(self.balances(source, target_before)["target"][DAY]["cageCount"], 3)
        target_before["rows"] = [{"id": "closed", "date": DAY, "cageCount": 0}]
        self.assertEqual(self.balances(source, target_before)["target"][DAY]["cageCount"], 0)

    def test_resaving_a_merged_mirror_only_syncs_the_independent_direction(self):
        self.save(self.sheet("other", "Z2026003"))
        self.save(
            self.sheet(
                "target",
                "Z2026002",
                rows=[{"id": "local", "date": DAY, "addedCount": 2}],
            )
        )
        self.save(
            self.sheet(
                "source",
                "Z2026001",
                initialCageCount=10,
                rows=[{"id": "out", "date": DAY, "removedCount": 3, "transferOutToIacuc": "Z2026002"}],
            )
        )
        target = get_quantity_sheet_for_write(self.conn, "target")
        row = target["rows"][0]
        self.assertEqual(row["addedCount"], 5)
        self.assertEqual(row["transferMirrorContrib"], {"source:out:Z2026002:out_to_in": 3})
        row.update(removedCount=1, removedType="转出", transferOutToIacuc="Z2026003")
        target = self.save(target)
        target = self.save(target)
        source = get_quantity_sheet_for_write(self.conn, "source")
        other = get_quantity_sheet_for_write(self.conn, "other")
        self.assertEqual([row["id"] for row in source["rows"]], ["out"])
        self.assertEqual([row["addedCount"] for row in other["rows"]], [1])
        balances = self.balances(source, target, other)
        self.assertEqual([balances[key][DAY]["cageCount"] for key in ("source", "target", "other")], [7, 4, 1])

    def test_saved_legacy_cage_movements_and_animal_detail_use_separate_units(self):
        for identity, iacuc, track_animals, expected_cages in (
            ("legacy", "Z2026001", False, 12),
            ("animal-detail", "Z2026002", True, 10),
        ):
            with self.subTest(track_animals=track_animals):
                sheet = self.save(
                    self.sheet(
                        identity,
                        iacuc,
                        roomId="room-a",
                        billingUnit="cage_day",
                        animalDetailEnabled=track_animals,
                        initialCageCount=10,
                        initialAnimalCount=20 if track_animals else None,
                        rows=[{"id": "move", "date": DAY, "addedCount": 2}],
                    )
                )
                self.assertEqual(quantity_sheet_pages(sheet)[0][11]["cageCount"], expected_cages)
                self.assertEqual(self.balances(sheet)[identity][DAY]["cageCount"], expected_cages)
                carry = previous_month_opening_balance(self.conn, "2026-11", iacuc, "room-a")
                self.assertEqual(carry["animalCount"], 22 if track_animals else None)
                self.assertEqual(carry["cageCount"], None if track_animals else 12)

    def animal_transfer(self):
        return self.sheet(
            "source",
            "Z2026001",
            billingUnit="animal_day",
            initialAnimalCount=10,
            rows=[{"id": "out", "date": DAY, "removedCount": 3, "animalCount": 7, "transferOutToIacuc": "Z2026002"}],
        )

    def test_new_cross_unit_transfer_leaves_no_changes_or_placeholder(self):
        self.save(self.sheet("other", "Z2026003", billingUnit="cage_day", animalDetailEnabled=True))
        source = self.animal_transfer()
        with self.assertRaisesRegex(ValueError, "尚无同单位的数量统计表"):
            self.save(source)
        self.assertIsNone(get_quantity_sheet_for_write(self.conn, "source"))
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM quantity_sheets").fetchone()[0], 1)

        target = self.save(self.sheet("target", "Z2026002", billingUnit="cage_day", initialCageCount=2))
        source["rows"].insert(
            0, {"id": "valid", "date": "2026-10-11", "removedCount": 1, "transferOutToIacuc": "Z2026003"}
        )
        audit_count = self.conn.execute("SELECT COUNT(*) FROM audit_events").fetchone()[0]
        with self.assertRaisesRegex(ValueError, "计数单位不同.*分别登记"):
            self.save(source)
        self.assertIsNone(get_quantity_sheet_for_write(self.conn, "source"))
        self.assertEqual(get_quantity_sheet_for_write(self.conn, "target"), target)
        self.assertEqual(get_quantity_sheet_for_write(self.conn, "other")["rows"], [])
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM audit_events").fetchone()[0], audit_count)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM quantity_sheet_transfer_links").fetchone()[0], 0)

    def test_historical_cross_unit_pair_allows_unrelated_edits_and_rejects_changed_count(self):
        self.save(
            self.sheet("target", "Z2026002", billingUnit="cage_day", animalDetailEnabled=True, initialCageCount=2)
        )
        source = self.save(self.animal_transfer())
        target = get_quantity_sheet_for_write(self.conn, "target")
        self.assertEqual(target["rows"][0]["addedCount"], 3)
        target["animalDetailEnabled"] = False
        with self.assertRaisesRegex(ValueError, "计数单位不同"):
            self.save(target)

        # Reproduce a historical row saved before the count-unit guard existed.
        with self.conn:
            update_quantity_sheet(self.conn, target, quantity_sheet_db_values(target))
        source["project"] = "补充项目名称"
        source = self.save(source)
        unchanged_target = get_quantity_sheet_for_write(self.conn, "target")
        self.assertEqual(unchanged_target, target)
        balances = self.balances(source, unchanged_target)
        self.assertEqual(balances["source"][DAY]["animalCount"], 7)
        self.assertEqual(balances["target"][DAY]["cageCount"], 2)

        source["rows"][0]["removedCount"] = 4
        with self.assertRaisesRegex(ValueError, "计数单位不同"):
            self.save(source)
        self.assertEqual(get_quantity_sheet_for_write(self.conn, "source")["rows"][0]["removedCount"], 3)
        self.assertEqual(get_quantity_sheet_for_write(self.conn, "target"), target)

    def test_can_register_cross_unit_closings_independently(self):
        target = self.save(self.sheet("target", "Z2026002", billingUnit="cage_day", initialCageCount=2))
        source = self.save(
            self.sheet(
                "source",
                "Z2026001",
                billingUnit="animal_day",
                initialAnimalCount=10,
                rows=[{"id": "out", "date": DAY, "animalCount": 7, "notes": "同日转出至 Z2026002"}],
            )
        )
        target["rows"] = [{"id": "closing", "date": DAY, "cageCount": 3, "notes": "同日接收自 Z2026001"}]
        target = self.save(target)
        balances = self.balances(source, target)
        self.assertEqual(balances["source"][DAY]["animalCount"], 7)
        self.assertEqual(balances["target"][DAY]["cageCount"], 3)
