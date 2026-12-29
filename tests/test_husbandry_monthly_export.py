"""Monthly room XLSX and ZIP data, date columns, filters and download safety."""

import json
import sqlite3
from io import BytesIO
from unittest.mock import patch
from zipfile import ZipFile

from openpyxl import load_workbook

from server_app.domains.husbandry import monthly_cages
from server_app.domains.quantity.application import quantity_sheet_db_values
from server_app.repositories.quantity_sheets import update_quantity_sheet
from tests.test_husbandry_monthly_cages import MONTH, ROOM_A, MonthlyCagesFixture


class MonthlyRoomExportTests(MonthlyCagesFixture):
    def room_reports(self, **filters):
        body = {"period": MONTH, "view": "monthlyCages", "version": self.query(**filters)["version"], **filters}
        return monthly_cages.snapshot(self.conn, {**body, "layout": "roomMonthly"}, export=True)["roomReports"]

    def test_room_reports_fold_matching_sheets_and_keep_daily_balances_and_gross_movements(self):
        self.sheet(
            "first",
            animalDetailEnabled=True,
            initialAnimalCount=9,
            initialCageCount=2,
            rows=[
                dict(
                    date="2024-03-02", addedType="购入", addedCount=5, removedType="死亡", removedCount=2, cageCount=3
                ),
                dict(
                    date="2024-03-02", addedType="分笼", addedCount=1, removedType="取材", removedCount=4, cageCount=1
                ),
                dict(date="2024-03-03", addedType="转入", addedCount=3, transferInFromIacuc="Z2024002"),
                dict(date="2024-03-03", removedType="转出", removedCount=1, transferOutToIacuc="Z2024003"),
                dict(date="2024-03-05", addedType="购入", addedCount=50, cageCount=99, notes="未来记录"),
            ],
        )
        self.sheet(
            "second",
            pi=" 甲 ",
            iacuc="z2024001（同组）",
            billingUnit="animal_day",
            initialCageCount=2,
            rows=[dict(date="2024-03-04", animalCount=0, cageCount=0, notes="清笼")],
        )
        before = self.conn.total_changes
        query = self.query()
        self.assertNotIn("roomReports", query)
        body = {"period": MONTH, "view": "monthlyCages", "version": query["version"]}
        self.assertEqual(monthly_cages.snapshot(self.conn, {**body, "layout": "roomMonthly"}), query)
        self.assertNotIn("roomReports", monthly_cages.snapshot(self.conn, body, export=True))
        [room] = self.room_reports()
        [row] = room["rows"]
        self.assertEqual((room, row["pi"], row["iacuc"]), ({**ROOM_A, "rows": [row]}, "甲", "Z2024001"))
        self.assertEqual((row["days"], row["closing"], row["movements"]), ([4, 3, 3, 1], 11, [5, 1, 3, 1, 4, 2]))
        for note in ("清笼", "从 Z2024002 转入", "转出至 Z2024003", "期末只数待确认"):
            self.assertIn(note, row["notes"])
        self.assertNotIn("未来记录", row["notes"])
        self.assertEqual(self.conn.total_changes, before)

    def test_room_reports_keep_cage_only_unknowns_separate_from_zero_and_supplement_rabbit_cages(self):
        self.sheet(
            "legacy",
            rows=[
                dict(date="2024-03-02", cageCount=0, notes="仅计笼"),
                dict(date="2024-03-03", addedType="购入", addedCount=2),
            ],
        )
        self.sheet(
            "rabbit",
            "b",
            billingUnit="animal_day",
            initialAnimalCount=3,
            husbandry={"status": "confirmed", "at": "saved"},
            rows=[dict(date="2024-03-03", animalCount=0)],
        )
        reports = {room["id"]: room["rows"] for room in self.room_reports()}
        [legacy], [rabbit] = reports["a"], reports["b"]
        self.assertEqual(legacy["days"], [None, 0, 2, 2])
        self.assertEqual((legacy["movements"], legacy["closing"]), ([None] * 6, None))
        self.assertIn("仅计笼", legacy["notes"])
        self.assertEqual((rabbit["days"], rabbit["closing"], rabbit["movements"]), ([3, 3, 0, 0], 0, [0] * 6))
        self.assertNotIn("待确认", rabbit["notes"])

    def test_room_reports_do_not_guess_missing_types_or_count_mirrored_cages_as_animals(self):
        self.sheet("legacy", "b", initialCageCount=3)
        self.sheet(
            "target",
            iacuc="Z2024002",
            animalDetailEnabled=True,
            initialAnimalCount=8,
            rows=[
                dict(date="2024-03-01", addedType="转入", addedCount=3, transferSourceSheetId="legacy"),
                dict(
                    date="2024-03-02",
                    addedType="转入",
                    addedCount=5,
                    transferInFromIacuc="Z2024001",
                    transferMirrorContrib={"legacy:r:Z2024002:out_to_in": 3},
                ),
                dict(date="2024-03-03", addedCount=4, animalCount=9),
            ],
        )
        [room] = self.room_reports(roomIds=["a"])
        [row] = room["rows"]
        self.assertEqual((room["id"], row["movements"], row["closing"]), ("a", [None, None, 2, 0, 0, 0], 9))
        self.assertIn("增减类型待核", row["notes"])
        self.assertIn("单位待核", row["notes"])
        self.assertNotIn("Z2024001", row["notes"])

    def download_rooms(self, **params):
        with patch("server_app.http.send_file_download") as send:
            send.side_effect = lambda handler, source, name, mime: setattr(
                self, "downloaded", (name, mime, source.read())
            )
            self.assertIs(self.call("export", layout="roomMonthly", **params), True)
            send.assert_called_once()
        return self.downloaded

    def test_room_workbook_layout_month_end_actual_dates_movements_audit_and_print(self):
        self.today = "2024-04-01"
        self.sheet(
            "s",
            pi="=2+3",
            animalDetailEnabled=True,
            initialAnimalCount=8,
            initialCageCount=2,
            rows=[
                dict(date="2024-03-06", addedType="购入", addedCount=10, cageCount=5),
                dict(date="2024-03-07", addedType="转入", addedCount=3, transferInFromIacuc="Z2024009", cageCount=6),
                dict(
                    date="2024-03-19", addedType="分笼", addedCount=1, removedType="转出", removedCount=5, cageCount=4
                ),
                dict(date="2024-03-31", removedType="取材", removedCount=4, cageCount=4),
                dict(
                    date="2024-03-31", removedType="死亡", removedCount=1, animalCount=12, cageCount=3, notes="本月核对"
                ),
            ],
        )
        self.sheet("other", iacuc="Z2024002", rows=[dict(date="2024-03-31", cageCount=0)])
        self.sheet("excluded", room="b", initialCageCount=500)
        report = self.query(roomIds=["a"])
        days = [1, 8, 15, 22, 29, 31]
        self.assertEqual(report["inventoryDays"], days)
        name, mime, data = self.download_rooms(roomIds=["a"], version=report["version"])
        self.assertEqual(name, "饲养月报表-珠江新城（2024年3月） 一室.xlsx")
        self.assertIn("spreadsheetml", mime)
        book = load_workbook(BytesIO(data))
        self.addCleanup(book.close)
        self.assertEqual(book.sheetnames, ["月报表"])
        ws = book.active
        self.assertEqual(ws["A1"].value, "屏障区饲养月报表")
        self.assertIn("一室", ws["E2"].value)
        for region in ("E3:J3", "K3:P3", "Q3:Q4", "R3:R4", "P8:R8"):
            self.assertIn(region, ws.merged_cells)
        self.assertEqual(ws["R3"].value, "2024/03/31\n总只数")
        self.assertEqual([c.value.strftime("%Y-%m-%d") for c in ws[4][4:10]], [f"2024-03-{d:02d}" for d in days])
        self.assertEqual([c.value for c in ws[4][10:16]], ["购入", "分笼", "转入", "转出", "取材", "死亡"])
        self.assertEqual((ws["C5"].value, ws["C5"].data_type), ("=2+3", "s"))
        self.assertEqual([c.value for c in ws[5][4:16]], [2, 6, 6, 4, 4, 3, 10, 1, 3, 5, 4, 1])
        self.assertIn("Z2024009", ws["Q5"].value)
        self.assertIn("本月核对", ws["Q5"].value)
        self.assertEqual(ws["R5"].value, 12)
        self.assertEqual(ws["J6"].value, 0)
        self.assertIsNone(ws["R6"].value)
        self.assertIsNone(ws["B5"].value)
        self.assertFalse(ws.column_dimensions["B"].hidden)
        for col in "EFGHIJKLMNOPR":
            self.assertEqual(ws[col + "7"].value, f'=IF(COUNT({col}5:{col}6)=0,"",SUM({col}5:{col}6))')
        self.assertEqual(ws.page_setup.orientation, "landscape")
        self.assertIn("$R$8", str(ws.print_area))
        self.assertIn("填写说明", ws["A9"].value)
        [audit] = self.conn.execute("SELECT payload FROM audit_events WHERE action='husbandry.exported'").fetchall()
        details = json.loads(audit["payload"])["after"]
        self.assertEqual(
            (details["filename"], details["layout"], details["inventoryDays"]),
            (name, "roomMonthly", days),
        )
        self.assertEqual(details["filters"]["roomIds"], ["a"])

    def test_room_zip_and_single_room_share_stable_names_and_leap_month_dates(self):
        month = "2024-02"
        for i, room in enumerate(["a", "b", "unused"]):
            self.sheet("sheet" + room, room, month=month, initialCageCount=3 + i)
        with self.conn:
            self.conn.execute("UPDATE rooms SET name='一室' WHERE id='unused'")
        report = self.query(period=month)
        self.assertEqual(report["inventoryDays"], [2, 9, 16, 23, 29])
        name, mime, data = self.download_rooms(period=month, version=report["version"], archive=True)
        self.assertEqual(mime, "application/zip")
        self.assertIn("2024年2月", name)
        with ZipFile(BytesIO(data)) as bundle:
            self.assertEqual(
                set(bundle.namelist()),
                {
                    "饲养月报表-珠江新城（2024年2月） 一室.xlsx",
                    "饲养月报表-珠江新城（2024年2月） 一室（2）.xlsx",
                    "饲养月报表-生物岛（2024年2月） 一室.xlsx",
                },
            )
            balances = []
            for file in bundle.namelist():
                book = load_workbook(BytesIO(bundle.read(file)))
                self.addCleanup(book.close)
                ws = book.active
                balances.append(ws["I5"].value)
                self.assertEqual(ws["Q3"].value, "2024/02/29\n总只数")
                self.assertTrue(ws.column_dimensions["B"].hidden)
                self.assertEqual(ws.max_row, 7)
                self.assertEqual([c.value.day for c in ws[4][4:9]], report["inventoryDays"])
                self.assertIn("$Q$7", str(ws.print_area))
            self.assertEqual(sorted(balances), [3, 4, 5])
        selected = self.query(period=month, roomIds=["unused"])
        room = next(r for r in selected["options"]["rooms"] if r["id"] == "unused")
        self.assertEqual(room["displayName"], "一室（2）")
        name, _, data = self.download_rooms(period=month, roomIds=["unused"], version=selected["version"])
        self.assertEqual(name, "饲养月报表-珠江新城（2024年2月） 一室（2）.xlsx")
        book = load_workbook(BytesIO(data))
        self.addCleanup(book.close)
        self.assertIn("一室（2）", book.active["E2"].value)
        self.assertEqual(book.active["I5"].value, 5)

    def test_friday_month_end_is_included_once_and_export_requires_the_following_month(self):
        self.today = "2025-02-28"
        self.sheet("last", month="2025-02", initialCageCount=9, rows=[dict(date=self.today, cageCount=1)])
        report = self.query(period="2025-02")
        self.assertEqual(report["inventoryDays"], [])
        early = self.call("export", period="2025-02", layout="roomMonthly", version=report["version"])
        self.assertEqual(early.status, 400)
        self.assertFalse(self.conn.execute("SELECT id FROM audit_events WHERE action='husbandry.exported'").fetchall())
        self.today = "2025-03-01"
        report = self.query(period="2025-02")
        self.assertEqual(report["inventoryDays"], [7, 14, 21, 28])
        _, _, data = self.download_rooms(period="2025-02", version=report["version"])
        book = load_workbook(BytesIO(data))
        self.addCleanup(book.close)
        ws = book.active
        self.assertEqual([c.value.day for c in ws[4][4:8]], report["inventoryDays"])
        self.assertEqual([c.value for c in ws[5][4:8]], [9, 9, 9, 1])
        self.assertEqual(ws["I4"].value, "购入")
        self.assertIn("E3:H3", ws.merged_cells)
        self.assertIn("I3:N3", ws.merged_cells)
        self.assertEqual(ws["P3"].value, "2025/02/28\n总只数")
        self.assertIn("$P$7", str(ws.print_area))

    def test_room_export_rejects_invalid_options_stale_versions_and_unknown_rooms_before_audit(self):
        self.today = "2024-04-02"
        self.sheet("s", initialCageCount=4)
        version = self.query()["version"]
        for days in (
            None,
            {},
            [1, 8, 15, 22, 29, 31],
            {"a": [6, 12, 20]},
            {"b": [1, 2, 3]},
            {"a": [True, 10, 18]},
            {"a": [2, 1, 3]},
            {"a": [7, 7, 14]},
            {"a": [7, 14, 31]},
            {"a": [2, 4]},
        ):
            self.assertEqual(self.call("export", version=version, layout="roomMonthly", inventoryDays=days).status, 400)
        self.assertEqual(self.query(inventoryDays=[])["inventoryDays"], [1, 8, 15, 22, 29, 31])
        self.assertEqual(self.call("export", version=version, inventoryDays=[]).status, 400)
        self.assertEqual(self.call("export", version=version, layout="roomMonthly", archive="no").status, 400)
        self.assertEqual(self.call("export", version=version, layout="invalid").status, 400)
        self.sheet("s2", initialCageCount=8)
        self.assertEqual(self.call("export", version=version, layout="roomMonthly").status, 409)
        self.assertEqual(self.call("export", actor=None, layout="roomMonthly").status, 401)
        self.assertEqual(
            self.conn.execute("SELECT COUNT(*) FROM audit_events WHERE action='husbandry.exported'").fetchone()[0], 0
        )

    def test_room_transfer_notes_follow_surviving_sources_and_merge_same_day_without_losing_counts(self):
        self.today = "2024-04-01"
        source = self.sheet("src", "b", iacuc="Z2024009", animalDetailEnabled=True)
        move = dict(date="2024-03-02", addedType="转入", addedCount=3)
        self.sheet(
            "dest",
            animalDetailEnabled=True,
            initialAnimalCount=2,
            rows=[
                dict(move, transferInFromIacuc="Z2024010", transferMirrorContrib={"src:r:Z2024001:out_to_in": 3}),
                dict(move, transferInFromIacuc="Z2024009"),
            ],
        )
        [room] = self.room_reports(roomIds=["a"])
        [row] = room["rows"]
        self.assertEqual(row["movements"][2], 6)
        self.assertIn("从 Z2024009 转入 6 只", row["notes"])
        self.assertIn("对方按原表登记，待核", row["notes"])
        self.assertNotIn("Z2024010", row["notes"])
        version = self.query(roomIds=["a"])["version"]
        source["iacuc"] = "Z2024011"
        with self.conn:
            update_quantity_sheet(self.conn, source, quantity_sheet_db_values(source))
        stale = self.call("export", layout="roomMonthly", roomIds=["a"], version=version)
        self.assertEqual(stale.status, 409)

    def test_8103_uses_the_same_columns_without_reading_current_approval_records(self):
        self.today = "2024-04-01"
        self.sheet("one", animalDetailEnabled=True, initialAnimalCount=8)
        with self.conn:
            self.conn.execute("UPDATE rooms SET name='8103' WHERE id='a'")

        def deny_applications(action, table, column, database, source):
            if action == sqlite3.SQLITE_READ and table == "experiment_applications":
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK

        self.conn.set_authorizer(deny_applications)
        self.addCleanup(self.conn.set_authorizer, None)
        _, _, data = self.download_rooms(version=self.query()["version"])
        book = load_workbook(BytesIO(data))
        self.addCleanup(book.close)
        ws = book.active
        self.assertEqual(ws.max_column, 18)
        self.assertEqual(ws["R3"].value, "2024/03/31\n总只数")
        self.assertEqual(ws["R5"].value, 8)
        self.assertNotIn("到期时间", "".join(str(c.value) for c in ws[3]))
        self.assertIn("$R$7", str(ws.print_area))

    def test_room_names_are_sanitized_and_zip_entries_cannot_collide(self):
        self.today = "2024-04-01"
        for room in ("a", "unused"):
            self.sheet(room, room, initialCageCount=2)
        with self.conn:
            self.conn.execute("UPDATE rooms SET name='../A' WHERE id='a'")
            self.conn.execute("UPDATE rooms SET name='..\\a' WHERE id='unused'")
        _, _, data = self.download_rooms(version=self.query()["version"])
        with ZipFile(BytesIO(data)) as bundle:
            self.assertEqual(len(set(name.casefold() for name in bundle.namelist())), 2)
            for name in bundle.namelist():
                self.assertNotRegex(name, r"[/\\]")
                self.assertTrue(name.endswith(".xlsx"))
