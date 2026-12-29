"""The monthly query and export must stay aligned with saved quantity calendars."""

import json
import sqlite3
import unittest
from contextlib import contextmanager
from io import BytesIO
from unittest.mock import Mock, patch

from openpyxl import load_workbook

from server_app.domains.husbandry import monthly_cages, routes
from server_app.domains.quantity.application import quantity_sheet_db_values
from server_app.legacy import initialize_schema
from server_app.pdf.quantity_document import quantity_sheet_pages
from server_app.repositories.quantity_sheets import insert_quantity_sheet, update_quantity_sheet
from server_app.web import read_quantity_actions

STAFF = {"id": "staff", "username": "staff", "role": "room_admin", "displayName": "饲养员"}
ADMIN = {"id": "admin", "username": "admin", "role": "admin", "displayName": "管理员"}
MONTH = "2024-03"
ROOM_A = {"id": "a", "name": "一室", "facility": "zhujiang", "facilityName": "珠江新城", "area": ""}
ROOM_B = {"id": "b", "name": "一室", "facility": "bioisland", "facilityName": "生物岛", "area": ""}
UNUSED_ROOM = {**ROOM_A, "id": "unused", "name": "空房"}


def room_usage(room, cage_days, share, closing, opening, average):
    return {**room, "cageDays": cage_days, "share": share, "closing": closing, "opening": opening, "average": average}


def legacy_counts(opening, recorded=4, sheets=1):
    return {
        "opening": opening,
        "closingComplete": True,
        "recordedDays": recorded,
        "partialDays": 0,
        "sheetCount": sheets,
        "animals": {
            "opening": None,
            "closing": None,
            "average": None,
            "days": [None] * 4,
            "recordedDays": 0,
            "partialDays": 0,
        },
        "added": [None] * 4,
        "removed": [None] * 4,
        "movementMissingSheets": sheets,
    }


class MonthlyCagesFixture(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.conn.row_factory = sqlite3.Row
        initialize_schema(self.conn)
        with self.conn:
            self.conn.executemany(
                "INSERT INTO rooms(id, name, payload) VALUES(?, ?, ?)",
                [
                    ("a", "一室", '{"facility":"zhujiang"}'),
                    ("b", "一室", '{"facility":"bioisland","defaultSpecies":"rabbit"}'),
                    ("unused", "空房", '{"facility":"zhujiang","defaultSpecies":"guinea_pig"}'),
                ],
            )
        self.today = "2024-03-04"
        self.enterContext(patch.object(monthly_cages, "today", side_effect=lambda: self.today))
        self.enterContext(patch.object(routes, "connect_db", self.connection))

    @contextmanager
    def connection(self):
        try:
            with self.conn:
                yield self.conn
        finally:
            self.conn.execute("PRAGMA query_only=OFF")

    def sheet(self, key, room="a", pi="甲", **kwargs):
        record = {
            "id": key,
            "month": MONTH,
            "roomId": room,
            "roomName": "",
            "iacuc": "Z2024001",
            "pi": pi,
            "updatedAt": "saved",
            "rows": [],
            **kwargs,
        }
        with self.conn:
            insert_quantity_sheet(self.conn, record, quantity_sheet_db_values(record))
        return record

    def call(self, action="report", *, actor=STAFF, **params):
        handler = Mock(path="/api/husbandry/" + action)
        handler.current_user.return_value = actor
        handler.read_json_body.return_value = {"view": "monthlyCages", "period": MONTH, **params}
        return routes.handle(handler, {})

    def query(self, **params):
        response = self.call(**params)
        self.assertEqual(response.status, 200, response.payload)
        return response.payload


class MonthlyCagesTests(MonthlyCagesFixture):
    def test_locked_rabbit_sheet_supplements_daily_trends_and_preview_without_rewriting_evidence(self):
        self.today = "2026-12-15"
        period = "2026-11"
        saved = self.sheet(
            "rabbit",
            "b",
            month=period,
            roomName="兔饲养间8",
            iacuc="S2025021",
            owner="乙",
            billingUnit="animal_day",
            rows=[{"date": "2026-11-01", "animalCount": 1, "cageCount": None}],
        )
        with self.conn:
            self.conn.execute(
                "INSERT INTO billing_workflows VALUES(?,?,?,?,?,?,?,?,?,?)",
                (
                    "sent",
                    "sent",
                    "pi::甲",
                    period,
                    "pi_merged_quantity_sheet",
                    "statement_sent",
                    None,
                    1,
                    "v1",
                    json.dumps({"pi": "甲", "iacucs": ["S2025021"]}),
                ),
            )
        before = self.conn.total_changes
        report = self.query(period=period)
        self.assertEqual((report["recordedDays"], report["partialDays"]), (30, 0))
        for level in (report, report["principals"][0], report["principals"][0]["protocols"][0]):
            self.assertEqual(level["days"], [1] * 30)
            self.assertEqual((level["average"], level["closing"], level["cageDays"]), (1, 1, 30))
        self.assertEqual(report["principals"][0]["protocols"][0]["rooms"], [room_usage(ROOM_B, 30, 1, 1, 1, 1)])
        handler = Mock()
        handler.require_user.return_value = ADMIN
        with patch.object(read_quantity_actions, "connect_db", self.connection):
            read_quantity_actions.ReadQuantityActionsMixin.get_quantity_sheet(
                handler, "/api/quantity-sheets/rabbit", "rabbit"
            )
        detail = handler.send_json.call_args.args[0]
        self.assertTrue(detail["item"]["lockedForSettlement"])
        self.assertEqual(detail["item"]["rows"], saved["rows"])
        self.assertEqual(detail["inferredCages"], {f"{period}-{day:02d}": 1 for day in range(1, 31)})
        self.assertEqual(self.conn.total_changes, before)
        self.assertIsNone(quantity_sheet_pages(detail["item"])[0][0]["cageCount"])
        book = self.export_book(period=period, version=report["version"])
        self.assertEqual(tuple(book["逐日趋势"].values)[1][1:], (1,) * 30)
        self.assertEqual(book["负责人汇总"]["D7"].value, 30)
        self.assertIn("一只一笼", book["负责人汇总"]["A4"].value)
        self.assertEqual(json.loads(self.conn.execute("SELECT payload FROM quantity_sheets").fetchone()[0]), saved)

    def test_single_housing_uses_known_balances_and_keeps_manual_counts_including_zero(self):
        with self.conn:
            self.conn.execute(
                """UPDATE rooms SET payload='{"facility":"zhujiang","defaultBillingItem":"dog"}' WHERE id='a'"""
            )
        self.sheet(
            "dog",
            initialAnimalCount=3,
            billingUnit="animal_day",
            rows=[
                {"date": "2024-03-02", "animalCount": 4, "cageCount": 0},
                {"date": "2024-03-03", "removedCount": 1},
                {"date": "2024-03-04", "animalCount": 5, "cageCount": 2},
            ],
        )
        self.sheet(
            "monkey",
            "gone",
            species="猕猴",
            animalDetailEnabled=True,
            rows=[
                {"date": "2024-03-01", "addedCount": 8},
                {"date": "2024-03-02", "animalCount": 2},
                {"date": "2024-03-03", "addedCount": 4},
                {"date": "2024-03-04", "removedCount": 6},
            ],
        )
        self.assertEqual(self.query(roomIds=["a"])["days"], [3, 0, 3, 2])
        self.assertEqual(self.query(roomIds=["gone"])["days"], [None, 2, 6, 0])
        self.assertEqual(self.query()["days"], [3, 2, 9, 2])

    def test_inference_stops_at_ambiguous_mirrors_invalid_balances_and_unknown_species(self):
        sheet = {
            "month": MONTH,
            "billingUnit": "animal_day",
            "roomName": "兔饲养间8",
            "initialAnimalCount": 1,
            "rows": [
                {"date": "2024-03-02", "addedCount": 2, "transferMirrorContrib": {"a": 2}},
                {"date": "2024-03-03", "animalCount": 3},
                {"date": "2024-03-04", "removedCount": 4},
            ],
        }
        preview = monthly_cages.inferred_cages
        self.assertEqual(preview(sheet, {}), {"2024-03-01": 1, "2024-03-03": 3})
        self.assertEqual(preview({**sheet, "month": "2024-00"}, {}), {})
        self.assertEqual(preview({**sheet, "billingUnit": "cage_day"}, {}), {})
        self.assertEqual(preview({**sheet, "roomName": "兔和小鼠"}, {}), {})
        self.assertEqual(preview(sheet, {"defaultSpecies": "rabbit", "defaultBillingItem": "mouse_standard"}), {})
        self.assertEqual(preview(sheet, {"defaultSpecies": "unknown"}), {})
        self.assertEqual(preview({**sheet, "initialAnimalCount": 0, "rows": []}, {}), {})

    def test_changed_room_species_invalidates_the_monthly_export(self):
        profile = {"facility": "bioisland", "defaultSpecies": "mouse", "defaultBillingItem": "mouse_standard"}
        with self.conn:
            self.conn.execute("UPDATE rooms SET payload=? WHERE id='b'", (json.dumps(profile),))
        sheet = self.sheet("animal", "b", roomName="兔饲养间8", billingUnit="animal_day", initialAnimalCount=1)
        first = self.query()
        self.assertEqual(first["days"], [1] * 4)
        self.assertEqual(list(monthly_cages.inferred_cages(sheet, profile).values()), first["days"])
        profile["billingProfileConfirmed"] = True
        with self.conn:
            self.conn.execute("UPDATE rooms SET payload=? WHERE id='b'", (json.dumps(profile),))
        self.assertEqual(monthly_cages.inferred_cages(sheet, profile), {})
        self.assertEqual(self.query()["days"], [None] * 4)
        self.assertEqual(self.call("export", version=first["version"]).status, 409)

    def test_independent_movement_totals_follow_scope_protocol_room_and_cutoff(self):
        self.sheet(
            "first",
            billingUnit="cage_day",
            animalDetailEnabled=True,
            rows=[
                {"date": "2024-03-01", "animalCount": 10, "cageCount": 3},
                {"date": "2024-03-02", "addedCount": 5, "addedType": "购入", "removedCount": 2, "removedType": "死亡"},
                {
                    "date": "2024-03-02",
                    "addedCount": 1,
                    "addedType": "分笼",
                    "removedCount": 4,
                    "removedType": "取材",
                    "animalCount": 25,
                    "cageCount": 5,
                },
                {"date": "2024-03-03", "removedCount": 3, "removedType": "转出"},
                {"date": "2024-03-05", "addedCount": 100, "removedCount": 75},
            ],
        )
        self.sheet(
            "same",
            "b",
            billingUnit="animal_day",
            initialAnimalCount=4,
            rows=[
                {"date": "2024-03-02", "addedCount": 2, "removedCount": 1},
                {"date": "2024-03-04", "animalCount": 0},
            ],
        )
        self.sheet(
            "second",
            iacuc="Z2024002",
            billingUnit="animal_day",
            initialCageCount=1,
            initialAnimalCount=2,
            rows=[{"date": "2024-03-03", "addedCount": 3, "addedType": "转入", "transferSourceSheetId": "first"}],
        )
        self.sheet(
            "other",
            pi="乙",
            billingUnit="animal_day",
            initialCageCount=1,
            initialAnimalCount=5,
            rows=[{"date": "2024-03-02", "removedCount": 4}],
        )
        before = self.conn.total_changes
        result = self.query()
        self.assertEqual((result["opening"], result["closing"], result["closingComplete"]), (9, 7, True))
        self.assertEqual(result["added"], [0, 8, 3, 0])
        self.assertEqual(result["removed"], [0, 11, 3, 0])
        self.assertEqual(
            result["animals"],
            {
                "opening": 21,
                "closing": 28,
                "days": [21, 33, 33, 28],
                "average": 115 / 4,
                "recordedDays": 4,
                "partialDays": 0,
            },
        )
        self.assertEqual(result["movementMissingSheets"], 0)
        first, second = result["principals"]
        self.assertEqual((first["sheetCount"], first["added"], first["removed"]), (3, [0, 8, 3, 0], [0, 7, 3, 0]))
        self.assertEqual((second["pi"], second["removed"]), ("乙", [0, 4, 0, 0]))
        protocol, transfer = first["protocols"]
        self.assertEqual(
            (protocol["sheetCount"], protocol["added"], protocol["removed"]), (2, [0, 8, 0, 0], [0, 7, 3, 0])
        )
        self.assertEqual(protocol["animals"]["days"], [14, 30, 27, 22])
        self.assertEqual((transfer["animals"]["days"], transfer["added"]), ([2, 2, 5, 5], [0, 0, 3, 0]))
        subset = self.query(facilities=["bioisland"], roomIds=["b"])
        for level in (subset, subset["principals"][0], subset["principals"][0]["protocols"][0]):
            self.assertEqual((level["opening"], level["closing"]), (4, 0))
            self.assertEqual(level["animals"]["days"], [4, 5, 5, 0])
            self.assertEqual((level["added"], level["removed"]), ([0, 2, 0, 0], [0, 1, 0, 0]))
        self.assertEqual(self.conn.total_changes, before)

    def test_unknown_opening_partial_closing_and_late_animal_balances_are_not_zero(self):
        self.sheet("legacy", initialCageCount=2, rows=[{"date": "2024-03-03", "addedCount": 15}])
        self.sheet(
            "late",
            pi="乙",
            billingUnit="animal_day",
            initialAnimalCount=0,
            rows=[
                {"date": "2024-03-01", "addedCount": 6},
                {"date": "2024-03-03", "animalCount": 3},
                {"date": "2024-03-04", "removedCount": 3},
            ],
        )
        self.sheet(
            "early",
            pi="丙",
            billingUnit="animal_day",
            initialCageCount=0,
            rows=[
                {"date": "2024-03-01", "animalCount": 0, "cageCount": 0},
                {"date": "2024-03-02", "addedCount": 3, "cageCount": 1},
            ],
        )
        report = self.query()
        self.assertIsNone(report["opening"])
        self.assertIsNone(report["animals"]["opening"])
        self.assertEqual((report["closing"], report["closingComplete"]), (18, False))
        self.assertEqual((report["movementMissingSheets"], report["added"]), (1, [6, 3, 0, 0]))
        self.assertEqual(report["animals"]["days"], [0, 3, 6, 3])
        self.assertEqual(report["animals"]["partialDays"], 4)
        legacy, early, late = report["principals"]
        self.assertEqual(legacy["added"], [None] * 4)
        self.assertEqual((early["opening"], early["animals"]["opening"]), (0, 0))
        self.assertEqual(late["animals"]["days"], [None, None, 3, 0])
        self.assertEqual((late["animals"]["recordedDays"], late["animals"]["average"]), (2, 3 / 4))

    def test_mirror_units_are_checked_across_filters_and_change_the_export_version(self):
        source = self.sheet("source", initialCageCount=4)
        self.sheet(
            "target",
            "b",
            iacuc="Z2024002",
            billingUnit="animal_day",
            initialAnimalCount=7,
            rows=[
                {"date": "2024-03-02", "addedCount": 3, "transferSourceSheetId": "source"},
                {
                    "date": "2024-03-03",
                    "addedCount": 5,
                    "removedCount": 1,
                    "transferMirrorContrib": {"source:row:Z2024002:out_to_in": 3},
                },
                {"date": "2024-03-04", "animalCount": 12},
            ],
        )
        report = self.query(roomIds=["b"])
        self.assertEqual(report["movementMissingSheets"], 1)
        self.assertEqual(report["added"], [0, None, 2, 0])
        self.assertEqual(report["removed"], [0, 0, 1, 0])
        self.assertEqual(report["animals"]["days"], [7, None, None, 12])
        source["animalDetailEnabled"] = True
        with self.conn:
            update_quantity_sheet(self.conn, source, quantity_sheet_db_values(source))
        current = self.query(roomIds=["b"])
        self.assertEqual(current["movementMissingSheets"], 0)
        self.assertEqual(current["added"], [0, 3, 5, 0])
        self.assertEqual(current["animals"]["days"], [7, 10, 14, 12])
        self.assertNotEqual(current["version"], report["version"])
        self.assertEqual(self.call("export", roomIds=["b"], version=report["version"]).status, 409)

    def test_invalid_legacy_rows_do_not_mask_known_movements_or_invent_animal_balances(self):
        self.sheet(
            "bad",
            animalDetailEnabled=True,
            initialAnimalCount=1,
            rows=[
                {"date": "2024-03-01", "removedCount": 2},
                {"date": "2024-03-02", "animalCount": 2},
                {"date": "2024-03-03", "addedCount": -1, "removedCount": 2},
                {"date": "2024-03-04", "addedCount": 3, "removedCount": "bad", "animalCount": 5},
            ],
        )
        report = self.query()
        self.assertEqual(report["animals"]["days"], [None, 2, None, 5])
        self.assertEqual(report["movementMissingSheets"], 1)
        self.assertEqual(report["added"], [0, 0, None, 3])
        self.assertEqual(report["removed"], [2, 0, 2, None])

    def test_other_species_calendar_matches_quantity_pdf_without_conversion_or_extra_transfer(self):
        legacy = self.sheet(
            "legacy",
            initialCageCount=0,
            fullExemption=True,
            rows=[
                {"date": "2024-03-02", "addedCount": 10},
                {"date": "2024-03-03", "addedCount": 2},
                {"date": "2024-03-03", "removedCount": 1},
                {"date": "2024-03-04", "cageCount": 0, "addedCount": 9},
                {"date": "2024-03-05", "cageCount": 900},
            ],
        )
        animal = self.sheet(
            "animal",
            "unused",
            "乙、丙",
            billingUnit="animal_day",
            rows=[
                {"date": "2024-03-01", "animalCount": 9},
                {"date": "2024-03-03", "cageCount": 2, "animalCount": 15},
                {"date": "2024-03-04", "addedCount": 4},
            ],
        )
        for sheet in (legacy, animal):
            expected = [row["cageCount"] for row in quantity_sheet_pages(sheet)[0][:4]]
            self.assertEqual(self.query(roomIds=[sheet["roomId"]])["days"], expected)
        result = self.query()
        self.assertEqual(result["days"], [None, 10, 13, 2])
        self.assertEqual((result["asOf"], result["sheetCount"]), (self.today, 2))
        self.assertEqual((result["recordedDays"], result["partialDays"]), (3, 1))
        self.assertEqual((result["average"], result["closing"], result["cageDays"]), (25 / 3, 2, 25))
        detailed_counts = {
            **legacy_counts(None, recorded=2),
            "animals": {
                "opening": 9,
                "days": [9, 9, 15, 19],
                "average": 13,
                "closing": 19,
                "recordedDays": 4,
                "partialDays": 0,
            },
            "added": [0, 0, 0, 4],
            "removed": [0] * 4,
            "movementMissingSheets": 0,
        }
        self.assertEqual(
            result["principals"],
            [
                {
                    "pi": "甲",
                    **legacy_counts(None, recorded=3),
                    "days": [None, 10, 11, 0],
                    "average": 7,
                    "closing": 0,
                    "cageDays": 21,
                    "share": 21 / 25,
                    "protocols": [
                        {
                            "iacuc": "Z2024001",
                            "owner": "",
                            **legacy_counts(None, recorded=3),
                            "days": [None, 10, 11, 0],
                            "rooms": [room_usage(ROOM_A, 21, 1, 0, None, 7)],
                            "average": 7,
                            "closing": 0,
                            "cageDays": 21,
                            "share": 1,
                        }
                    ],
                },
                {
                    "pi": "乙、丙",
                    **detailed_counts,
                    "days": [None, None, 2, 2],
                    "average": 4 / 3,
                    "closing": 2,
                    "cageDays": 4,
                    "share": 4 / 25,
                    "protocols": [
                        {
                            "iacuc": "Z2024001",
                            "owner": "",
                            **detailed_counts,
                            "days": [None, None, 2, 2],
                            "rooms": [room_usage(UNUSED_ROOM, 4, 1, 2, None, 4 / 3)],
                            "average": 4 / 3,
                            "closing": 2,
                            "cageDays": 4,
                            "share": 1,
                        }
                    ],
                },
            ],
        )

    def test_protocols_group_within_principal_and_use_filtered_parent_cage_days(self):
        self.sheet("one", iacuc="z2024001（备注）", owner=" 张三；李四 ", initialCageCount=2)
        self.sheet("two", "b", " 甲 ", iacuc="Z2024001", owner="李四/王五", initialCageCount=1)
        self.sheet("later", iacuc="Z2024002", owner="赵六", rows=[{"date": "2024-03-03", "cageCount": 4}])
        self.sheet("unknown", "b", iacuc="", initialCageCount=1)
        self.sheet("zero", iacuc="Z2024003", rows=[{"date": "2024-03-01", "cageCount": 0}])
        self.sheet("other", "b", "乙", iacuc="Z2024001", owner="周七", initialCageCount=4)
        first, second = self.query()["principals"]
        self.assertEqual((first["pi"], first["share"], first["days"]), ("甲", 24 / 40, [4, 4, 8, 8]))
        self.assertEqual(
            first["protocols"],
            [
                {
                    "iacuc": "Z2024001",
                    "owner": "张三、李四、王五",
                    **legacy_counts(3, sheets=2),
                    "days": [3] * 4,
                    "rooms": [room_usage(ROOM_A, 8, 2 / 3, 2, 2, 2), room_usage(ROOM_B, 4, 1 / 3, 1, 1, 1)],
                    "average": 3,
                    "closing": 3,
                    "cageDays": 12,
                    "share": 12 / 24,
                },
                {
                    "iacuc": "Z2024002",
                    "owner": "赵六",
                    **legacy_counts(None, recorded=2),
                    "days": [None, None, 4, 4],
                    "rooms": [room_usage(ROOM_A, 8, 1, 4, None, 2)],
                    "average": 2,
                    "closing": 4,
                    "cageDays": 8,
                    "share": 8 / 24,
                },
                {
                    "iacuc": "",
                    "owner": "",
                    **legacy_counts(1),
                    "days": [1] * 4,
                    "rooms": [room_usage(ROOM_B, 4, 1, 1, 1, 1)],
                    "average": 1,
                    "closing": 1,
                    "cageDays": 4,
                    "share": 4 / 24,
                },
                {
                    "iacuc": "Z2024003",
                    "owner": "",
                    **legacy_counts(0),
                    "days": [0] * 4,
                    "rooms": [room_usage(ROOM_A, 0, None, 0, 0, 0)],
                    "average": 0,
                    "closing": 0,
                    "cageDays": 0,
                    "share": 0,
                },
            ],
        )
        self.assertEqual(second["protocols"][0]["cageDays"], 16)
        self.assertEqual(second["protocols"][0]["owner"], "周七")
        self.assertEqual(second["protocols"][0]["rooms"], [room_usage(ROOM_B, 16, 1, 4, 4, 4)])
        subset = self.query(roomIds=["a"])["principals"][0]["protocols"]
        self.assertEqual((subset[0]["owner"], subset[0]["days"]), ("张三、李四", [2] * 4))
        self.assertEqual(subset[0]["rooms"], [room_usage(ROOM_A, 8, 1, 2, 2, 2)])
        self.assertEqual(
            [(p["iacuc"], p["share"]) for p in subset], [("Z2024001", 0.5), ("Z2024002", 0.5), ("Z2024003", 0)]
        )

    def test_room_shares_merge_known_cage_days_and_keep_unregistered_areas_blank(self):
        with self.conn:
            self.conn.execute("UPDATE rooms SET payload=json_set(payload, '$.area', '  A 区  ') WHERE id='a'")
            self.conn.execute("UPDATE rooms SET area=' 南区 ' WHERE id='b'")
        self.sheet("first", initialCageCount=1)
        self.sheet("later", rows=[{"date": "2024-03-03", "cageCount": 2}])
        self.sheet("missing")
        self.sheet("rabbit", "b", billingUnit="animal_day", initialAnimalCount=1)
        self.sheet("zero", "unused", rows=[{"date": "2024-03-01", "cageCount": 0}])
        self.sheet("unknown", "gone", roomName="8103")
        result = self.query()
        room_a = {**ROOM_A, "area": "A 区"}
        room_b = {**ROOM_B, "area": "南区"}
        gone = {"id": "gone", "name": "8103", "facility": "unknown", "facilityName": "设施待核对", "area": ""}
        self.assertEqual(result["options"]["rooms"], [room_b, gone, room_a, UNUSED_ROOM])
        protocol = result["principals"][0]["protocols"][0]
        self.assertEqual((protocol["days"], protocol["cageDays"]), ([2, 2, 4, 4], 12))
        self.assertEqual(
            protocol["rooms"],
            [
                room_usage(room_a, 8, 2 / 3, 3, None, 2),
                room_usage(room_b, 4, 1 / 3, 1, 1, 1),
                room_usage(UNUSED_ROOM, 0, 0, 0, 0, 0),
                room_usage(gone, None, None, None, None, None),
            ],
        )
        subset = self.query(facilities=["zhujiang"])
        self.assertEqual(subset["options"], result["options"])
        self.assertEqual(
            subset["principals"][0]["protocols"][0]["rooms"],
            [room_usage(room_a, 8, 1, 3, None, 2), room_usage(UNUSED_ROOM, 0, 0, 0, 0, 0)],
        )

    def test_room_averages_use_filtered_recorded_days_and_openings_require_all_room_sheets(self):
        self.sheet("first", initialCageCount=2)
        self.sheet("second", rows=[{"date": "2024-03-01", "cageCount": 1}, {"date": "2024-03-03", "cageCount": 0}])
        self.sheet("late", "b", rows=[{"date": "2024-03-03", "cageCount": 3}])
        self.sheet("missing", "b")
        protocol = self.query()["principals"][0]["protocols"][0]
        self.assertIsNone(protocol["opening"])
        self.assertEqual(
            protocol["rooms"],
            [room_usage(ROOM_A, 10, 10 / 16, 2, 3, 10 / 4), room_usage(ROOM_B, 6, 6 / 16, 3, None, 6 / 4)],
        )
        subset = self.query(roomIds=["b"])
        self.assertEqual(subset["recordedDays"], 2)
        self.assertEqual(subset["principals"][0]["protocols"][0]["rooms"], [room_usage(ROOM_B, 6, 1, 3, None, 3)])

    def test_room_closing_uses_only_known_balances_at_the_cutoff(self):
        self.sheet(
            "first",
            initialCageCount=5,
            rows=[{"date": "2024-03-04", "cageCount": 0}, {"date": "2024-03-05", "cageCount": 50}],
        )
        self.sheet("second", rows=[{"date": "2024-03-04", "cageCount": 2}])
        self.sheet(
            "rabbit",
            "b",
            billingUnit="animal_day",
            initialAnimalCount=4,
            rows=[{"date": "2024-03-04", "transferMirrorContrib": {"source": 1}, "addedCount": 1}],
        )
        self.sheet("cleared", "unused", initialCageCount=1, rows=[{"date": "2024-03-04", "cageCount": 0}])
        protocol = self.query()["principals"][0]["protocols"][0]
        self.assertEqual((protocol["days"], protocol["closing"]), ([10, 10, 10, 2], 2))
        self.assertEqual(
            protocol["rooms"],
            [
                room_usage(ROOM_A, 17, 17 / 32, 2, None, 17 / 4),
                room_usage(ROOM_B, 12, 12 / 32, None, 4, 3),
                room_usage(UNUSED_ROOM, 3, 3 / 32, 0, 1, 3 / 4),
            ],
        )
        subset = self.query(roomIds=["b"])["principals"][0]["protocols"][0]
        self.assertIsNone(subset["closing"])
        self.assertEqual(subset["rooms"], [room_usage(ROOM_B, 12, 1, None, 4, 4)])

    def test_calendar_month_total_daily_series_and_shares_use_raw_cage_days(self):
        period = "2023-11"
        self.sheet("first", month=period, initialCageCount=10)
        self.sheet(
            "second",
            "b",
            "乙",
            month=period,
            rows=[
                {"date": "2023-11-01", "cageCount": 0},
                {"date": "2023-11-16", "cageCount": 10},
            ],
        )
        result = self.query(period=period)
        self.assertEqual(result["days"], [10] * 15 + [20] * 15)
        self.assertEqual((result["cageDays"], result["average"], result["closing"]), (450, 15, 20))
        self.assertEqual((result["recordedDays"], result["partialDays"]), (30, 0))
        first, second = result["principals"]
        self.assertEqual((first["pi"], first["days"], first["average"]), ("甲", [10] * 30, 10))
        self.assertEqual((second["pi"], second["days"], second["average"]), ("乙", [0] * 15 + [10] * 15, 5))
        self.assertEqual([row["share"] for row in (first, second)], [2 / 3, 1 / 3])
        self.assertEqual([f"{row['share']:.1%}" for row in (first, second)], ["66.7%", "33.3%"])

        book = self.export_book(period=period, version=result["version"])
        summary = book["负责人汇总"]
        self.assertEqual(summary["C5"].value, "月末笼数")
        self.assertEqual((summary["B6"].value, summary["C6"].value, summary["D6"].value), (15, 20, 450))
        self.assertEqual(summary["E7"].number_format, "0.0%")
        self.assertAlmostEqual(summary["E7"].value, 2 / 3)
        trend = book["逐日趋势"]
        self.assertEqual((trend.max_column, trend.max_row), (31, 6))
        self.assertEqual((trend["B1"].value, trend["AE1"].value), ("2023-11-01", "2023-11-30"))
        self.assertEqual(tuple(trend.values)[-1], ("乙", *second["days"]))

    def test_cleared_cages_remain_zero_and_keep_their_earlier_days(self):
        self.sheet("one", initialCageCount=6, rows=[{"date": "2024-03-02", "removedCount": 6}])
        self.sheet("two", "b", "乙", initialCageCount=3)
        result = self.query()
        self.assertEqual(result["days"], [9, 3, 3, 3])
        self.assertEqual(result["closing"], 3)
        self.assertEqual(
            result["principals"][1],
            {
                "pi": "甲",
                **legacy_counts(6),
                "days": [6, 0, 0, 0],
                "average": 1.5,
                "cageDays": 6,
                "share": 1 / 3,
                "closing": 0,
                "protocols": [
                    {
                        "iacuc": "Z2024001",
                        "owner": "",
                        **legacy_counts(6),
                        "days": [6, 0, 0, 0],
                        "rooms": [room_usage(ROOM_A, 6, 1, 0, 6, 1.5)],
                        "average": 1.5,
                        "closing": 0,
                        "cageDays": 6,
                        "share": 1,
                    }
                ],
            },
        )

    def test_combined_principals_and_mirrors_are_counted_once_in_saved_units(self):
        self.sheet(
            "origin",
            pi="甲、乙",
            initialCageCount=10,
            rows=[
                {"date": "2024-03-02", "removedCount": 3, "transferOutToIacuc": "Z2024002"},
            ],
        )
        self.sheet(
            "target",
            "b",
            "甲、乙",
            iacuc="Z2024002",
            rows=[
                {"date": "2024-03-02", "addedCount": 5, "transferMirrorContrib": {"origin:id:Z2024002:out_to_in": 3}},
            ],
        )
        self.sheet("detailed", animalDetailEnabled=True, rows=[{"date": "2024-03-01", "addedCount": 10}])
        result = self.query()
        self.assertEqual(result["days"], [10, 12, 12, 12])
        self.assertEqual(result["partialDays"], 4)
        self.assertEqual(result["principals"][0]["pi"], "甲、乙")
        self.assertEqual(result["principals"][0]["share"], 1)
        detailed_counts = {
            **legacy_counts(None, recorded=0),
            "closingComplete": False,
            "added": [10, 0, 0, 0],
            "removed": [0] * 4,
            "movementMissingSheets": 0,
        }
        self.assertEqual(
            result["principals"][1],
            {
                "pi": "甲",
                **detailed_counts,
                "days": [None] * 4,
                "average": None,
                "closing": None,
                "cageDays": None,
                "share": None,
                "protocols": [
                    {
                        "iacuc": "Z2024001",
                        "owner": "",
                        **detailed_counts,
                        "days": [None] * 4,
                        "rooms": [room_usage(ROOM_A, None, None, None, None, None)],
                        "average": None,
                        "closing": None,
                        "cageDays": None,
                        "share": None,
                    }
                ],
            },
        )

    def test_facility_and_room_intersection_keeps_unfiltered_month_options(self):
        self.sheet("one", initialCageCount=1)
        self.sheet("two", "b", initialCageCount=3)
        self.sheet("another", "b", initialCageCount=4)
        self.sheet("prior", "unused", month="2024-02", initialCageCount=60)
        self.sheet("pending", "", "", initialCageCount=5)
        self.sheet("deleted", "gone", roomName="原房名", initialCageCount=10)
        report = self.query(facilities=["bioisland", "bioisland"], roomIds=["b", "a", "b"])
        self.assertEqual(report, self.query(facilities=["bioisland"], roomIds=["a", "b"]))
        self.assertEqual(report["days"], [7] * 4)
        self.assertEqual(report["sheetCount"], 2)
        self.assertEqual(report["principals"][0]["protocols"][0]["rooms"], [room_usage(ROOM_B, 28, 1, 7, 7, 7)])
        self.assertEqual(self.query(roomIds=["a", "b"], facilities=["bioisland", "zhujiang"])["closing"], 8)
        self.assertEqual(report["options"], self.query()["options"])
        rooms = report["options"]["rooms"]
        self.assertEqual(len(rooms), 4)
        self.assertEqual({r["facility"] for r in rooms}, {"bioisland", "zhujiang", "unknown"})
        self.assertEqual(self.query(facilities=["unknown"])["closing"], 15)
        unknown = next(r for r in rooms if r["name"] == "房间待核对")
        self.assertTrue(unknown["id"])
        self.assertEqual(self.query(roomIds=[unknown["id"]])["principals"][0]["pi"], "")
        self.assertEqual(self.query(roomIds=["gone"])["closing"], 10)
        empty = self.query(roomIds=["a"], facilities=["bioisland"])
        self.assertEqual((empty["sheetCount"], empty["days"], empty["principals"]), (0, [None] * 4, []))
        self.assertEqual(self.query(), self.query(roomIds=[], facilities=[]))

    def test_unknown_and_zero_are_distinct_including_leap_month(self):
        self.sheet(
            "feb",
            month="2024-02",
            rows=[
                {"date": "2024-02-29", "cageCount": 0},
                {"date": "2024-02-30", "cageCount": 10},
            ],
        )
        february = self.query(period="2024-02", actor=ADMIN)
        self.assertEqual(february["asOf"], "2024-02-29")
        self.assertEqual(february["days"], [None] * 28 + [0])
        self.assertEqual((february["recordedDays"], february["partialDays"]), (1, 0))
        self.assertEqual((february["closing"], february["average"], february["cageDays"]), (0, 0, 0))
        self.assertIsNone(february["principals"][0]["share"])
        self.assertIsNone(february["principals"][0]["protocols"][0]["share"])
        result = self.query()
        self.assertEqual(result["days"], [None] * 4)
        self.assertEqual((result["recordedDays"], result["partialDays"]), (0, 0))
        self.assertEqual((result["closing"], result["average"], result["cageDays"]), (None, None, None))

    def test_login_validation_and_read_scope(self):
        for action in ("report", "export"):
            self.assertEqual(self.call(action, actor=None).status, 401)
        for invalid in ("2024-04", "2024", "2024-3", "2023-13", "", None, 202403):
            self.assertEqual(self.call(period=invalid).status, 400)
        for malformed in (None, "a", {"a": 1}, [" "], [False], [1]):
            self.assertEqual(self.call(roomIds=malformed).status, 400)
            self.assertEqual(self.call(facilities=malformed).status, 400)
        self.sheet("one", initialCageCount=5)
        reads = set()

        def watch(action, table, column, database, source):
            if action == sqlite3.SQLITE_READ:
                reads.add(table)
            return sqlite3.SQLITE_OK

        self.conn.set_authorizer(watch)
        before = self.conn.total_changes
        self.query()
        self.assertEqual(reads, {"rooms", "quantity_sheets"})
        self.assertEqual(self.conn.total_changes, before)

    def test_export_rechecks_filters_cutoff_room_and_content_without_timestamp_change(self):
        sheet = self.sheet("one", initialCageCount=3)

        def version():
            return self.query()["version"]

        def reject(**params):
            self.assertEqual(self.call("export", **params).status, 409)

        with patch("server_app.http.send_file_download") as send:
            first = version()
            reject()
            reject(version=first, roomIds=["a"])
            reject(version=first, facilities=["zhujiang"])
            self.today = "2024-03-05"
            reject(version=first)
            before = version()
            with self.conn:
                self.conn.execute("UPDATE rooms SET name='新房名' WHERE id='a'")
            reject(version=before)
            before = version()
            with self.conn:
                self.conn.execute("UPDATE rooms SET payload=json_set(payload, '$.area', '东区') WHERE id='a'")
            reject(version=before)
            before = version()
            sheet["initialCageCount"] = 8
            with self.conn:
                update_quantity_sheet(self.conn, sheet, quantity_sheet_db_values(sheet))
            reject(version=before)
            before = version()
            sheet["owner"] = "张三"
            with self.conn:
                update_quantity_sheet(self.conn, sheet, quantity_sheet_db_values(sheet))
            reject(version=before)
            send.assert_not_called()
        self.assertFalse(self.conn.execute("SELECT id FROM audit_events WHERE action='husbandry.exported'").fetchall())

    def export_book(self, **params):
        output = BytesIO()

        def capture(handler, file, name, mime):
            self.assertIn(params.get("period", MONTH), name)
            self.assertIn("spreadsheetml", mime)
            output.write(file.read())

        with patch("server_app.http.send_file_download", side_effect=capture):
            self.assertIs(self.call("export", **params), True)
        output.seek(0)
        book = load_workbook(output)
        self.addCleanup(book.close)
        return book

    def test_export_preserves_numbers_blanks_literal_pi_and_audits_scope(self):
        self.sheet(
            "one",
            pi="=1+2",
            rows=[
                {"date": "2024-03-02", "cageCount": 2},
                {"date": "2024-03-03", "cageCount": 0},
            ],
        )
        self.sheet("other", "b", initialCageCount=80)
        result = self.query(roomIds=["a"])
        book = self.export_book(version=result["version"], roomIds=["a", "a"])
        self.assertEqual(book.sheetnames, ["负责人汇总", "逐日趋势"])
        summary = book["负责人汇总"]
        self.assertIn("一室", summary["A2"].value)
        self.assertEqual(summary["C5"].value, "截止日笼数")
        self.assertEqual((summary["A7"].value, summary["A7"].data_type), ("=1+2", "s"))
        for cell in (summary["B6"], summary["B7"]):
            self.assertEqual(cell.number_format, "#,##0")
            self.assertAlmostEqual(cell.value, 2 / 3)
        self.assertEqual([summary[k].value for k in ("C7", "D7", "E7")], [0, 2, 1])
        trend = book["逐日趋势"]
        self.assertEqual((trend["A5"].value, trend["A5"].data_type), ("=1+2", "s"))
        daily = list(trend.values)
        self.assertEqual(daily[1][1:], tuple(result["days"]))
        self.assertEqual(daily[2][1:], (0, 1, 1, 1))
        self.assertEqual(daily[3][1:], (1, 0, 0, 0))
        self.assertEqual(daily[4][1:], tuple(result["principals"][0]["days"]))
        [event] = self.conn.execute("SELECT payload FROM audit_events WHERE action='husbandry.exported'").fetchall()
        details = json.loads(event["payload"])["after"]
        self.assertEqual(details["filters"], {"facilities": [], "roomIds": ["a"]})
        self.assertEqual((details["view"], details["version"]), ("monthlyCages", result["version"]))
