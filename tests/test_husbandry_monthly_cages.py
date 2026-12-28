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

STAFF = {"id": "staff", "username": "staff", "role": "room_admin", "displayName": "饲养员"}
ADMIN = {"id": "admin", "username": "admin", "role": "admin", "displayName": "管理员"}
MONTH = "2024-03"


class MonthlyCagesTests(unittest.TestCase):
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
                    ("unused", "空房", '{"facility":"zhujiang"}'),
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

    def test_raw_calendar_matches_quantity_pdf_without_conversion_or_extra_transfer(self):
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
            "b",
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
        self.assertEqual(
            result["principals"],
            [
                {
                    "pi": "甲",
                    "days": [None, 10, 11, 0],
                    "average": 7,
                    "closing": 0,
                    "cageDays": 21,
                    "share": 21 / 25,
                    "protocols": [{"iacuc": "Z2024001", "average": 7, "closing": 0, "cageDays": 21, "share": 1}],
                },
                {
                    "pi": "乙、丙",
                    "days": [None, None, 2, 2],
                    "average": 4 / 3,
                    "closing": 2,
                    "cageDays": 4,
                    "share": 4 / 25,
                    "protocols": [{"iacuc": "Z2024001", "average": 4 / 3, "closing": 2, "cageDays": 4, "share": 1}],
                },
            ],
        )

    def test_protocols_group_within_principal_and_use_filtered_parent_cage_days(self):
        self.sheet("one", iacuc="z2024001（备注）", initialCageCount=2)
        self.sheet("two", "b", " 甲 ", iacuc="Z2024001", initialCageCount=1)
        self.sheet("later", iacuc="Z2024002", rows=[{"date": "2024-03-03", "cageCount": 4}])
        self.sheet("unknown", "b", iacuc="", initialCageCount=1)
        self.sheet("zero", iacuc="Z2024003", rows=[{"date": "2024-03-01", "cageCount": 0}])
        self.sheet("other", "b", "乙", iacuc="Z2024001", initialCageCount=4)
        first, second = self.query()["principals"]
        self.assertEqual((first["pi"], first["share"], first["days"]), ("甲", 24 / 40, [4, 4, 8, 8]))
        self.assertEqual(
            first["protocols"],
            [
                {"iacuc": "Z2024001", "average": 3, "closing": 3, "cageDays": 12, "share": 12 / 24},
                {"iacuc": "Z2024002", "average": 2, "closing": 4, "cageDays": 8, "share": 8 / 24},
                {"iacuc": "", "average": 1, "closing": 1, "cageDays": 4, "share": 4 / 24},
                {"iacuc": "Z2024003", "average": 0, "closing": 0, "cageDays": 0, "share": 0},
            ],
        )
        self.assertEqual(second["protocols"][0]["cageDays"], 16)
        subset = self.query(roomIds=["a"])["principals"][0]["protocols"]
        self.assertEqual(
            [(p["iacuc"], p["share"]) for p in subset], [("Z2024001", 0.5), ("Z2024002", 0.5), ("Z2024003", 0)]
        )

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
                "days": [6, 0, 0, 0],
                "average": 1.5,
                "cageDays": 6,
                "share": 1 / 3,
                "closing": 0,
                "protocols": [{"iacuc": "Z2024001", "average": 1.5, "closing": 0, "cageDays": 6, "share": 1}],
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
        self.assertEqual(
            result["principals"][1],
            {
                "pi": "甲",
                "days": [None] * 4,
                "average": None,
                "closing": None,
                "cageDays": None,
                "share": None,
                "protocols": [{"iacuc": "Z2024001", "average": None, "closing": None, "cageDays": None, "share": None}],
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
            sheet["initialCageCount"] = 8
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
