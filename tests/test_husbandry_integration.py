"""Full in-memory receipt -> quantity -> husbandry report boundaries."""

import json
import sqlite3
import unittest
from contextlib import closing, contextmanager
from copy import deepcopy
from io import BytesIO
from unittest.mock import Mock, patch

from openpyxl import load_workbook

from server_app.cache import invalidate_data_cache_prefixes
from server_app.domains.husbandry import arrivals, links, repository, routes, service
from server_app.domains.husbandry.projection import ReportVersion, digest
from server_app.domains.quantity.application import delete_quantity_sheet, save_quantity_sheet
from server_app.domains.reception.certificate_repository import save_registration
from server_app.domains.state import intake_commands
from server_app.legacy import initialize_schema
from server_app.repositories.entities import upsert_intake_batch, upsert_placement_task
from server_app.repositories.quantity_sheets import get_quantity_sheet_for_write
from server_app.shared.concurrency import StaleWriteError
from tests.test_intake_summary import reservation

ADMIN = {"id": "a1", "username": "admin", "role": "admin", "displayName": "测试管理员"}
STAFF = {
    "id": "r1",
    "username": "staff",
    "role": "room_admin",
    "displayName": "饲养员",
    "roomIds": [],
    "billingLockAllowed": False,
}
ETHICS = "Z2027001"
MONTH = "2027-01"


def section(report, key):
    return next(s for s in report["sections"] if s["key"] == key)


def draft(identity="sheet-a", *, opening=0, cages=0, rows=(), **kwargs):
    return {
        "id": identity,
        "roomId": "room-8013",
        "roomName": "8013",
        "month": MONTH,
        "iacuc": ETHICS,
        "pi": "测试负责人",
        "billingUnit": "cage_day",
        "animalDetailEnabled": True,
        "rows": [{"id": "initial", "date": MONTH + "-01", "animalCount": opening, "cageCount": cages}, *rows],
        "husbandry": {},
        **kwargs,
    }


def purchase(source, quantity, day="2027-01-11", key="buy", **extra):
    return {
        "id": key,
        "date": day,
        "addedCount": quantity,
        "addedType": "购入",
        "purchase": {"sourceId": source["sourceId"], "version": source["version"]},
        **extra,
    }


class HusbandryIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        initialize_schema(self.conn)
        with self.conn:
            self.conn.execute("UPDATE husbandry_activation SET start_date='2027-01-01'")
            self.add_room("room-8013", "8013", "zhujiang", "mouse")
            self.add_room("room-rabbit", "兔一室", "bioisland", "rabbit")
            self.add_room("room-monkey", "猴一室", "bioisland", "monkey")
        self.as_of = "2027-02-15"
        for module in (arrivals, links, service):
            self.enterContext(patch.object(module, "today", side_effect=lambda: self.as_of))
        self.enterContext(patch.object(routes, "connect_db", self.connection))

    @contextmanager
    def connection(self):
        # Each route normally gets a new connection. Restore read/write mode between requests.
        try:
            with self.conn:
                yield self.conn
        finally:
            self.conn.execute("PRAGMA query_only=OFF")

    def add_room(self, key, name, facility, species):
        value = {
            "id": key,
            "name": name,
            "facility": facility,
            "defaultSpecies": species,
            "defaultBillingItem": "mouse_standard" if species == "mouse" else species,
        }
        self.conn.execute("INSERT INTO rooms(id,name,payload) VALUES(?,?,?)", (key, name, json.dumps(value)))

    def batch(self, index=1, **fields):
        batch = reservation(
            index,
            **{
                "status": "received",
                "intakePurpose": "housing",
                "roomName": "8013",
                "intakeDate": "2027-01-04",
                "receipts": [{"id": "actual", "actualReceiptDate": "2027-01-06"}],
                "quantity": 30,
                "updatedAt": "2027-01-06T12:00:00Z",
                "pi": "测试负责人",
                "iacuc": ETHICS,
                **fields,
            },
        )
        with self.conn:
            upsert_intake_batch(self.conn, batch)
        return batch

    def register(self, batch, **quantities):
        lines = [{"id": f"line-{key}", "receiptId": key, "quantity": value} for key, value in quantities.items()]
        with self.conn:
            save_registration(
                self.conn,
                {
                    "id": "registration-" + batch["id"],
                    "batchId": batch["id"],
                    "totalQuantity": sum(quantities.values()),
                    "updatedAt": "2027-01-14T09:00:00Z",
                    "sourceBatchUpdatedAt": batch["updatedAt"],
                    "lines": lines,
                },
            )

    def test_blocked_source_version_is_byte_equivalent_for_split_empty_and_unicode_input(self):
        header = [MONTH, "2027-01-27", {"pi": "李，A"}, {"房间1": {"name": "一室"}}]
        records = [{"序号": n, "movement": [{"b": n % 2 == 0, "a": None}], "note": '"][,\\n'} for n in range(1027)]
        for length in (0, 1, 512, 513, 1027):
            for size in (1, 512):
                version = ReportVersion(*header)
                items = records[:length]
                for i in range(0, length, size):
                    version.add(b"[]")
                    version.add(
                        json.dumps(
                            items[i : i + size], ensure_ascii=False, sort_keys=True, separators=(",", ":")
                        ).encode()
                    )
                version.add(b"[]")
                self.assertEqual(
                    version.finish(items, ["v1", "v2"]), digest(["husbandry-report-v3", *header, items, ["v1", "v2"]])
                )

    def test_page_reuse_uses_all_sources_even_when_registration_and_batch_stamps_are_unchanged(self):
        invalidate_data_cache_prefixes("husbandry_arrivals::")
        self.addCleanup(invalidate_data_cache_prefixes, "husbandry_arrivals::")
        batch = self.batch()
        self.register(batch, actual=27)

        def snapshot(page=1):
            with closing(sqlite3.connect(":memory:")) as reader:
                reader.row_factory = sqlite3.Row
                self.conn.backup(reader)
                reader.execute("PRAGMA query_only=ON")
                reader.execute("BEGIN")
                return service.snapshot(reader, {"period": MONTH, "page": page})

        first = snapshot()
        with patch.object(arrivals, "_events", side_effect=AssertionError("recomputed unchanged block")):
            self.assertEqual(snapshot(2)["version"], first["version"])
        with self.conn:
            self.conn.execute("UPDATE reception_registrations SET payload=json_set(payload,'$.lines[0].quantity',23)")
        registration = snapshot()
        self.assertNotEqual(registration["version"], first["version"])
        self.assertEqual(registration, service.snapshot(self.conn, {"period": MONTH}))
        self.batch(receipts=[{"id": "actual", "actualReceiptDate": "2027-01-07"}])
        changed = snapshot()
        self.assertNotEqual(changed["version"], registration["version"])
        with self.conn:
            self.conn.execute("UPDATE rooms SET name='different' WHERE id='room-8013'")
        moved = snapshot()
        self.assertNotEqual(moved["version"], changed["version"])
        with self.conn:
            self.conn.execute("UPDATE husbandry_activation SET start_date='2027-01-03'")
        self.assertNotEqual(snapshot()["version"], moved["version"])
        with patch.object(arrivals, "report_blocks", side_effect=AssertionError("writer accessed shared cache")):
            self.conn.execute("BEGIN IMMEDIATE")
            self.conn.execute("UPDATE intake_batches SET status='pending_print'")
            self.assertNotEqual(service.snapshot(self.conn, {"period": MONTH})["version"], moved["version"])
            self.conn.rollback()
        self.assertEqual(snapshot(), service.snapshot(self.conn, {"period": MONTH}))

    def call(self, action, body=None, actor=STAFF):
        handler = Mock(path="/api/husbandry/" + action)
        handler.current_user.return_value = actor
        handler.read_json_body.return_value = body
        return routes.handle(handler, {})

    def report(self, key, **settings):
        response = self.call("report", {"period": MONTH, "section": key, **settings})
        self.assertEqual(response.status, 200, response.payload.get("error"))
        json.dumps(response.payload)
        return response.payload

    def candidates(self, room="room-8013", **kwargs):
        return arrivals.candidates(self.conn, MONTH, ETHICS, room, **kwargs)["items"]

    def check(self, sheet):
        result = self.call("check", {"sheet": sheet})
        self.assertEqual(result.status, 200, result.payload.get("error"))
        return result.payload

    def save(self, sheet, actor=STAFF):
        with self.conn:
            save_quantity_sheet(self.conn, {"sheet": sheet, "expectedUpdatedAt": sheet.get("updatedAt", "")}, actor)
        return get_quantity_sheet_for_write(self.conn, sheet["id"])

    def confirm(self, sheet):
        summary = self.check(sheet)
        sheet["husbandry"] = {"confirm": True, "token": summary["token"]}
        return self.save(sheet)

    def test_8013_prefill_edit_28_and_release_allocation_without_rewriting_receipt(self):
        received = self.batch()
        self.batch(2, status="printed")
        self.batch(3, intakePurpose="direct_sampling")
        self.batch(4, iacuc="Z2027002")
        self.batch(5, roomName="其他房间")
        result = self.call("purchases?month=2027-01&iacuc=Z2027001&roomId=room-8013")
        [source] = result.payload["items"]
        self.assertEqual(
            (source["receiptDate"], source["expectedDate"], source["quantity"]), ("2027-01-06", "2027-01-11", 30)
        )
        self.assertTrue(source["auto"])
        self.assertFalse(source["verified"])
        self.assertIn("实收", source["issue"])
        row = purchase(source, 28, cageCount=5)
        row["purchase"].update(verified=True, quantity=28, batchId="untrusted")
        saved = self.save(draft(rows=[row]))
        link = saved["rows"][1]["purchase"]
        self.assertEqual((link["batchId"], link["quantity"], link["verified"]), (received["id"], 30, False))
        self.assertEqual(saved["husbandry"]["animals"], 28)
        self.assertEqual(self.conn.execute("SELECT quantity FROM husbandry_purchases").fetchone()[0], 28)
        self.assertEqual(
            self.conn.execute("SELECT quantity FROM intake_batches WHERE id=?", (received["id"],)).fetchone()[0], 30
        )
        [balance] = self.candidates()
        self.assertEqual((balance["remaining"], balance["multiple"], balance["auto"]), (2, True, False))
        self.assertEqual(self.candidates(sheet_id=saved["id"])[0]["remaining"], 30)
        [project] = section(self.report("projects"), "projects")["rows"]
        self.assertEqual((project["purchased"], project["registered"], project["animals"]), (28, 28, None))
        self.assertIn("实收待核", project["status"])
        with (
            patch.object(intake_commands, "connect_db", self.connection),
            self.assertRaisesRegex(ValueError, "饲养购入"),
        ):
            intake_commands.persist_intake_batch_status_reversal(
                {
                    "action": "receipt",
                    "ids": [received["id"]],
                    "expectedVersions": {received["id"]: received["updatedAt"]},
                },
                ADMIN,
            )
        self.assertTrue(repository.has_links(self.conn, received["id"]))
        with self.conn:
            delete_quantity_sheet(self.conn, STAFF, saved["id"])
        self.assertFalse(repository.has_links(self.conn, received["id"]))
        self.assertEqual(self.candidates()[0]["remaining"], 30)

    def test_verified_split_receipts_dates_and_card_counts_do_not_allocate_animals(self):
        batch = self.batch(
            receipts=[
                {"id": "r1", "actualReceiptDate": "2027-01-04", "cardCount": 3},
                {"id": "r2", "actualReceiptDate": "2027-01-13", "cardCount": 2},
            ]
        )
        pending = self.candidates()
        self.assertEqual(len(pending), 2)
        self.assertTrue(all(r["ambiguous"] and not r["auto"] and r["quantity"] is None for r in pending))
        self.register(batch, r1=15, r2=13)
        items = sorted(self.candidates(), key=lambda r: r["receiptDate"])
        self.assertEqual([(r["expectedDate"], r["quantity"]) for r in items], [("2027-01-11", 15), ("2027-01-18", 13)])
        self.assertTrue(all(r["verified"] for r in items))
        self.assertNotEqual(items[0]["sourceId"], items[1]["sourceId"])
        saved = self.save(draft(rows=[purchase(items[0], 15), purchase(items[1], 13, "2027-01-18", "second")]))
        self.assertEqual(saved["husbandry"]["animals"], 28)
        self.assertEqual(self.candidates(), [])
        [total] = section(self.report("overview", facility="zhujiang"), "overview")["rows"][:1]
        self.assertEqual((total["received"], total["moved"]), (28, 28))

    def test_month_end_backlog_agrees_in_month_comparison_year_and_export(self):
        self.as_of = "2027-03-15"
        self.batch()
        self.batch(2, receipts=[])
        self.batch(3, receipts=[{"id": "actual", "actualReceiptDate": "2027-03-05"}])
        for period in ("2027-02", "2027-03", "2027"):
            report = self.report("issues", period=period)
            self.assertEqual(report["undatedReceipts"], 1)
            issues = section(report, "issues")["rows"]
            self.assertEqual(sum(row["period"] == "日期待核" for row in issues), 1)
            self.assertEqual(len(issues), 2 if period == "2027-02" else 3)
            export = service.snapshot(self.conn, {"period": period, "version": report["version"]}, export=True)
            self.assertEqual(section(report, "overview")["rows"], section(export, "overview")["rows"])
            for key in ("overview", "species"):
                for row in section(export, key)["rows"]:
                    if row["period"] == "2027-02":
                        self.assertEqual((row["receiptCount"], row["arrivalIssues"]), (0, 1))
                    if row["period"] == "2027":
                        self.assertEqual((row["receiptCount"], row["arrivalIssues"]), (2, 2))
            feb = [r for r in section(export, "overview")["rows"] if r["period"] == "2027-02"]
            self.assertTrue(feb)
        filtered = self.report("issues", period="2027", facility="bioisland")
        self.assertEqual(filtered["undatedReceipts"], 0)
        self.assertFalse(section(filtered, "issues")["rows"])

    def test_missing_dates_ambiguous_rooms_future_and_actual_task_override(self):
        missing = self.batch(receipts=[])
        future = self.batch(2, receipts=[{"id": "actual", "actualReceiptDate": "2027-01-31"}])
        self.as_of = "2027-01-31"
        [row] = self.candidates()
        self.assertEqual((row["batchNo"], row["future"], row["auto"]), (future["batchNo"], True, False))
        self.assertEqual(row["expectedDate"], "2027-02-01")
        [issue] = [r for r in section(self.report("issues"), "issues")["rows"] if r["batchId"] == missing["id"]]
        self.assertIn("缺实际接收日期", issue["issue"])
        with self.conn:
            self.add_room("duplicate", "8013", "bioisland", "mouse")
        self.assertEqual(self.candidates(), [])
        with self.conn:
            upsert_placement_task(
                self.conn,
                {
                    "id": "task",
                    "sourceBatchId": future["id"],
                    "sourceReceiptId": "actual",
                    "status": "active",
                    "targetRoomId": "room-8013",
                    "actualMoveInDate": "2027-01-31",
                    "animalCount": 1,
                },
            )
        [row] = self.candidates()
        self.assertEqual((row["expectedDate"], row["quantity"]), ("2027-01-31", 30))

    def test_two_sheets_cannot_overdraw_or_reuse_stale_source_and_errors_are_atomic(self):
        batch = self.batch()
        [old] = self.candidates()
        self.register(batch, actual=21)
        with self.assertRaises(StaleWriteError):
            self.save(draft(rows=[purchase(old, 1)]))
        [current] = self.candidates()
        for rows in ([purchase(current, 22)], [purchase(current, 15), purchase(current, 7, key="extra")]):
            with self.assertRaises(StaleWriteError):
                self.save(draft(rows=rows))
        self.assertIsNone(get_quantity_sheet_for_write(self.conn, "sheet-a"))
        self.assertFalse(repository.has_links(self.conn, batch["id"]))
        self.assertEqual(
            self.conn.execute("SELECT count(*) FROM audit_events WHERE action='quantity_sheet.created'").fetchone()[0],
            0,
        )
        self.save(draft(rows=[purchase(current, 17)]))
        with self.assertRaises(StaleWriteError):
            self.save(draft("sheet-b", rows=[purchase(current, 5)]))
        self.save(draft("sheet-b", rows=[purchase(current, 4)]))
        self.assertEqual(self.candidates(), [])
        self.assertEqual(self.conn.execute("SELECT sum(quantity) FROM husbandry_purchases").fetchone()[0], 21)
        self.assertEqual(len(section(self.report("projects"), "projects")["rows"]), 2)

    def test_before_receipt_wrong_room_wrong_units_and_changed_registration_do_not_write(self):
        batch = self.batch()
        self.register(batch, actual=31)
        [current] = self.candidates()
        for row in (
            purchase(current, 5, "2027-01-05"),
            purchase(current, 1, addedType="分笼"),
            purchase(current, 1, transferInFromIacuc="Z2027002"),
            purchase(current, 0),
        ):
            with self.assertRaises(ValueError):
                self.save(draft(rows=[row]))
        with self.assertRaises(ValueError):
            self.save(draft(rows=[purchase(current, 2)], animalDetailEnabled=False))
        with self.assertRaises(StaleWriteError):
            self.save(draft(rows=[purchase(current, 2)], roomId="unknown"))
        self.batch(updatedAt="2027-01-18T10:00:00Z")
        [revised] = self.candidates()
        self.assertFalse(revised["verified"])
        self.assertIsNone(revised["quantity"])
        with self.assertRaises(StaleWriteError):
            self.save(draft(rows=[purchase(current, 2)]))
        self.assertFalse(repository.has_links(self.conn, batch["id"]))

    def test_month_end_review_binds_exact_rows_and_later_edits_cancel_confirmation(self):
        record = draft(
            opening=20,
            cages=4,
            rows=[
                {"id": "day1", "date": "2027-01-04", "addedCount": 4, "addedType": "分笼"},
                {"id": "day2", "date": "2027-01-04", "removedCount": 1, "removedType": "死亡"},
                {"id": "day3", "date": "2027-01-29", "removedCount": 3, "removedType": "取材", "animalCount": 19},
            ],
        )
        review = self.check(record)
        self.assertEqual((review["opening"], review["split"], review["deaths"], review["sampled"]), (20, 4, 1, 3))
        self.assertEqual((review["theoretical"], review["animals"], review["canConfirm"]), (20, 19, True))
        self.assertIn("理论与登记结余不一致", review["issues"])
        record["husbandry"] = {"confirm": True, "token": review["token"]}
        altered = deepcopy(record)
        altered["rows"][-1]["animalCount"] = 20
        with self.assertRaises(StaleWriteError):
            self.save(altered)
        saved = self.save(record)
        self.assertEqual(saved["husbandry"]["status"], "confirmed")
        [summary] = section(self.report("projects"), "projects")["rows"]
        self.assertEqual((summary["animals"], summary["difference"]), (19, -1))
        replacement = deepcopy(saved)
        replacement["husbandry"] = {}
        replacement["rows"][-1]["animalCount"] = 20
        updated = self.save(replacement)
        self.assertEqual(updated["husbandry"]["status"], "pending")
        with self.assertRaises(StaleWriteError):
            self.save(saved)
        self.assertIsNone(section(self.report("projects"), "projects")["rows"][0]["animals"])

    def test_previous_confirmed_month_is_a_check_and_never_rewrites_the_current_opening(self):
        prior = draft("prior", month="2026-12", opening=8, cages=2)
        prior["rows"][0]["date"] = "2026-12-01"
        self.confirm(prior)
        self.confirm(draft(opening=9, cages=2))
        [project] = section(self.report("projects"), "projects")["rows"]
        self.assertEqual(project["opening"], 9)
        self.assertIn("期初只数与上月确认结余不一致", project["status"])
        self.assertEqual(get_quantity_sheet_for_write(self.conn, "prior")["husbandry"]["animals"], 8)

    def test_purchase_requires_whole_animal_counts_and_rolls_back_all_links(self):
        self.batch()
        [source] = self.candidates()
        for value in (0, 1.5, True, -1):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.save(draft(rows=[purchase(source, value)]))
        self.assertEqual(self.candidates()[0]["remaining"], 30)
        self.assertIsNone(get_quantity_sheet_for_write(self.conn, "sheet-a"))

    def test_current_month_cage_only_and_explicit_zero(self):
        self.as_of = "2027-01-08"
        item = draft(opening=8, cages=3, rows=[{"id": "scheduled", "date": "2027-01-22", "animalCount": 10}])
        review = self.check(item)
        self.assertEqual(review["animals"], 8)
        self.assertFalse(review["canConfirm"])
        with self.assertRaises(ValueError):
            self.confirm(item)
        self.as_of = "2027-02-15"
        cages = draft(cages=4, animalDetailEnabled=False, rows=[{"id": "more", "date": "2027-01-14", "addedCount": 2}])
        review = self.check(cages)
        self.assertEqual(review["cages"], 6)
        self.assertIsNone(review["animals"])
        self.assertIsNone(review["purchased"])
        self.assertFalse(review["canConfirm"])
        saved = self.save(cages)
        saved["animalDetailEnabled"] = True
        with self.assertRaisesRegex(ValueError, "切换计数单位"):
            self.save(saved)
        zero = self.confirm(draft("empty", opening=0, cages=0))
        self.assertEqual(zero["husbandry"]["animals"], 0)

    def test_island_conversion_is_read_only_and_applies_to_daily_weekly_and_closing_stats(self):
        record = draft(
            roomId="room-rabbit",
            roomName="兔一室",
            billingUnit="animal_day",
            opening=6,
            cages=None,
            rows=[
                {"id": "in", "date": "2027-01-08", "addedType": "购入", "addedCount": 2},
                {"id": "manual", "date": "2027-01-15", "cageCount": 2, "balanceSource": "manual"},
                {"id": "out", "date": "2027-01-22", "removedType": "取材", "removedCount": 8, "animalCount": 0},
            ],
        )
        self.assertEqual(self.check(record)["cages"], 2)
        saved = self.confirm(record)
        self.assertEqual((saved["husbandry"]["animals"], saved["husbandry"]["cages"]), (0, 2))
        report = self.report("daily", facility="bioisland")
        row = section(report, "overview")["rows"][0]
        self.assertEqual((row["completeDays"], row["recordedDays"], row["missingDays"]), (31, 31, 0))
        self.assertEqual((row["cageDays"], row["recordedAvgCages"], row["avgCages"]), (154, 5, 5))
        self.assertEqual((row["recordedMaxCages"], row["recordedMaxDate"]), (8, "2027-01-08"))
        self.assertEqual((row["cages"], row["animals"], row["missingCages"]), (0, 0, 0))
        daily = section(report, "daily")["rows"]
        self.assertEqual([d["date"] for d in daily if "请核对" in d["status"]], ["2027-01-15"])
        weekly = section(self.report("fridays"), "fridays")["rows"]
        self.assertEqual([d["cages"] for d in weekly], [6, 8, 8, 0, 0, 0])
        for key in ("rooms", "species", "projects"):
            [detail] = section(self.report(key), key)["rows"]
            self.assertEqual((detail["cages"], detail["animals"]), (0, 0))
        [issue] = section(self.report("issues"), "issues")["rows"]
        self.assertIn("01-15 登记笼数与只数不符", issue["issue"])
        self.assertEqual(get_quantity_sheet_for_write(self.conn, saved["id"]), saved)

    def test_mirrored_transfer_cancels_peer_confirmation_without_new_external_receipts(self):
        target = self.confirm(draft("peer", opening=3, cages=1, iacuc="Z2027002"))
        self.assertEqual(target["husbandry"]["status"], "confirmed")
        self.confirm(
            draft(
                opening=9,
                cages=2,
                rows=[
                    {
                        "id": "transfer",
                        "date": "2027-01-16",
                        "removedType": "转出",
                        "removedCount": 4,
                        "transferOutToIacuc": "Z2027002",
                    }
                ],
            )
        )
        peer = get_quantity_sheet_for_write(self.conn, "peer")
        self.assertEqual(peer["husbandry"]["status"], "pending")
        self.assertEqual(peer["rows"][-1]["transferSourceSheetId"], "sheet-a")
        [species] = section(self.report("species"), "species")["rows"]
        self.assertEqual((species["purchased"], species["transferIn"], species["transferOut"]), (0, 4, 4))
        self.assertEqual((species["animals"], species["registered"], species["missingAnimals"]), (5, 12, 1))
        self.assertIsNone(species["received"])

    def test_bioisland_rabbit_discrepancy_resolution_and_concurrent_reviews(self):
        rabbit = self.batch(species="rabbit", roomName="兔一室")
        self.register(rabbit, actual=9)
        self.batch(2, species="monkey", roomName="猴一室")
        self.assertEqual(self.candidates("room-monkey")[0]["expectedDate"], "2027-01-06")
        [source] = self.candidates("room-rabbit")
        self.assertEqual(source["expectedDate"], "2027-01-13")
        first = next(s for s in arrivals.arrivals(self.conn, "2027-01-08") if s["species"] == "兔")
        self.assertEqual(first["isolated"], 9)
        self.save(
            draft(
                roomId="room-rabbit",
                roomName="兔一室",
                billingUnit="animal_day",
                rows=[purchase(source, 7, "2027-01-13", animalCount=7, cageCount=2)],
            )
        )

        def rabbit_record():
            report = self.report("arrivals", species="兔")
            return section(report, "arrivals")["rows"][0]

        initial = rabbit_record()
        self.assertIsNone(initial["isolated"])
        self.assertEqual(initial["remaining"], 2)
        review = {
            "sourceId": source["sourceId"],
            "revision": initial["revision"],
            "date": "2027-01-14",
            "quantity": 1,
            "kind": "继续隔离",
        }
        self.assertEqual(self.call("isolation", review).status, 400)
        self.assertEqual(self.call("isolation", {**review, "kind": "其他"}).status, 400)
        self.assertEqual(self.call("isolation", {**review, "kind": "死亡"}).status, 200)
        self.assertEqual(self.call("isolation", {**review, "kind": "死亡"}).status, 409)
        after = rabbit_record()
        self.assertEqual(after["remaining"], 1)
        self.assertNotEqual(after["revision"], review["revision"])
        self.assertEqual(self.call("isolation", {**review, "revision": after["revision"]}).status, 200)
        final = rabbit_record()
        self.assertEqual((final["isolated"], final["isolationDeaths"], final["moved"]), (1, 1, 7))
        self.assertEqual(self.conn.execute("SELECT count(*) FROM husbandry_isolation").fetchone()[0], 2)
        self.assertEqual(
            self.conn.execute(
                "SELECT count(*) FROM audit_events WHERE action='husbandry.isolation' AND actor_user_id=?",
                (STAFF["id"],),
            ).fetchone()[0],
            2,
        )
        self.assertTrue(repository.has_links(self.conn, rabbit["id"]))

    def test_no_automatic_isolation_for_unverified_or_historical_receipts(self):
        self.batch(roomName="兔一室", species="rabbit")
        historical = self.batch(
            2, roomName="兔一室", species="rabbit", receipts=[{"id": "prior", "actualReceiptDate": "2026-12-31"}]
        )
        self.register(historical, prior=12)
        cases = list(arrivals.arrivals(self.conn, "2027-01-06"))
        self.assertEqual(len(cases), 2)
        for item in cases:
            self.assertFalse(item["canReview"])
            self.assertIsNone(item["isolated"])
            self.assertEqual(
                self.call(
                    "isolation",
                    {
                        "sourceId": item["sourceId"],
                        "revision": item["revision"],
                        "kind": "死亡",
                        "quantity": 1,
                        "date": "2027-01-20",
                    },
                ).status,
                409,
            )
        self.assertFalse(repository.has_links(self.conn, historical["id"]))

    def test_all_routes_require_login_report_and_export_share_the_same_revision(self):
        for action in ("report", "check", "purchases", "export", "isolation"):
            with (
                self.subTest(action=action),
                patch.object(routes, "connect_db", side_effect=AssertionError("unauthorized DB read")),
            ):
                self.assertEqual(self.call(action, actor=None).status, 401)
        saved = self.save(draft(opening=7, cages=3))
        report = self.report("daily")
        self.assertEqual(section(report, "daily")["total"], 31)
        self.assertEqual(len(section(report, "daily")["rows"]), 31)
        request = {"period": MONTH, "version": report["version"]}
        output = BytesIO()

        def capture(handler, file, name, mime):
            self.assertIn(MONTH, name)
            self.assertIn("spreadsheetml", mime)
            output.write(file.read())

        with patch("server_app.http.send_file_download", side_effect=capture) as send:
            self.assertTrue(self.call("export", request))
            self.assertEqual(self.call("export", {**request, "species": "小鼠"}).status, 409)
            saved["rows"][0]["cageCount"] = 4
            self.save(saved)
            self.assertEqual(self.call("export", request).status, 409)
            send.assert_called_once()
        output.seek(0)
        book = load_workbook(output, read_only=True)
        try:
            data = book["每日饲养统计"].iter_rows(values_only=True)
            header = next(data)
            self.assertEqual(
                [r[header.index("笼数")] for r in data], [r["cages"] for r in section(report, "daily")["rows"]]
            )
        finally:
            book.close()
        [event] = self.conn.execute(
            "SELECT actor_user_id FROM audit_events WHERE action='husbandry.exported'"
        ).fetchall()
        self.assertEqual(event[0], STAFF["id"])
