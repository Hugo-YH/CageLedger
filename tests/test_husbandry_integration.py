"""Full in-memory receipt -> quantity -> husbandry report boundaries."""

import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from copy import deepcopy
from io import BytesIO
from pathlib import Path
from threading import Barrier
from unittest.mock import Mock, patch

from openpyxl import load_workbook

from server_app.cache import invalidate_data_cache_prefixes
from server_app.domains.husbandry import arrivals, links, page_cache, projection, repository, routes, service
from server_app.domains.husbandry.projection import ReportVersion, digest
from server_app.domains.quantity.application import delete_quantity_sheet, quantity_sheet_db_values, save_quantity_sheet
from server_app.domains.reception.certificate_repository import save_registration
from server_app.domains.state import intake_commands
from server_app.legacy import initialize_schema
from server_app.repositories.entities import upsert_intake_batch, upsert_placement_task
from server_app.repositories.quantity_sheets import get_quantity_sheet_for_write, insert_quantity_sheet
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

    def test_receipt_positions_decode_only_selected_ranges_and_keep_a_private_copy(self):
        invalidate_data_cache_prefixes("husbandry_arrivals::")
        self.addCleanup(invalidate_data_cache_prefixes, "husbandry_arrivals::")
        header = [MONTH, "2027-01-27", {}, {}]
        blocks = [[(i,) for i in range(512)], [(512,)], [(i,) for i in range(513, 546)], []]

        def project(rows):
            return [{"批次": i, "分次": n} for (i,) in rows for n in range(i % 4)]

        expected = [item for rows in blocks for item in project(rows)]

        def read(build):
            cursor = Mock()
            cursor.fetchmany.side_effect = blocks
            version = ReportVersion(*header)
            result = projection.report_blocks(cursor, "test-positions", build, version)
            self.assertEqual(version.finish([], []), digest(["husbandry-report-v3", *header, expected, []]))
            return result

        self.assertEqual(list(read(project)), expected)
        cached = Mock(side_effect=AssertionError("unexpected projection rebuild"))
        values = read(cached)
        with patch.object(json, "loads", wraps=json.loads) as decode:
            self.assertEqual(values[0], expected[0])
            self.assertEqual(values[1], expected[1])
            self.assertEqual(values[len(expected) - 1], expected[-1])
            self.assertEqual(decode.call_count, 2)
        self.assertEqual(list(values), expected)
        values[0]["批次"] = "临时编辑"
        self.assertEqual(list(read(cached)), expected)
        with self.assertRaises(IndexError):
            _ = values[len(expected)]

    def read_snapshot(self, **params):
        with closing(sqlite3.connect(":memory:")) as reader:
            reader.row_factory = sqlite3.Row
            self.conn.backup(reader)
            reader.execute("PRAGMA query_only=ON")
            reader.execute("BEGIN")
            result = service.snapshot(reader, {"period": MONTH, **params})
            self.assertEqual(reader.total_changes, 0)
            return result

    def test_page_reuse_uses_all_sources_even_when_registration_and_batch_stamps_are_unchanged(self):
        invalidate_data_cache_prefixes("husbandry_arrivals::", "husbandry_page::")
        self.addCleanup(invalidate_data_cache_prefixes, "husbandry_arrivals::", "husbandry_page::")
        batch = self.batch()
        self.register(batch, actual=27)

        def snapshot(page=1):
            return self.read_snapshot(page=page)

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

    def test_read_only_pages_reuse_the_overview_and_only_expand_requested_days(self):
        invalidate_data_cache_prefixes("husbandry_page::")
        self.addCleanup(invalidate_data_cache_prefixes, "husbandry_page::")
        rabbit = self.batch(roomName="兔一室", species="rabbit")
        self.register(rabbit, actual=8)
        with self.conn:
            for i in range(56):
                sheet = draft(str(i), opening=i, cages=i % 6, iacuc=f"Z{i // 2}", updatedAt="same")
                insert_quantity_sheet(self.conn, sheet, quantity_sheet_db_values(sheet))
            for i in range(3):
                sheet = draft(f"feb-{i}", month="2027-02", updatedAt="same", iacuc=f"Z{i}")
                sheet["rows"] = [{"date": "2027-02-01", "animalCount": 4, "cageCount": 2}]
                insert_quantity_sheet(self.conn, sheet, quantity_sheet_db_values(sheet))
        for period in (MONTH, "2027"):

            def baseline(period=period, **params):
                return service.snapshot(self.conn, {"period": period, **params})

            expected = baseline()
            with patch(
                "server_app.domains.husbandry.report_daily._day_record", side_effect=AssertionError("eager days")
            ):
                first = self.read_snapshot(period=period)
            self.assertEqual(first, expected)
            first["options"].clear()
            first["sections"][0]["rows"].clear()
            for name, page in [
                ("overview", 1),
                ("rooms", 1),
                ("species", 1),
                ("projects", 2),
                ("daily", 1),
                ("daily", 2),
                ("daily", 18),
                ("fridays", 2),
                ("arrivals", 1),
                ("issues", 1),
                ("daily", 1000),
            ]:
                with self.subTest(period=period, section=name, page=page):
                    params = {"section": name, "page": page}
                    expected = baseline(**params)
                    with patch.object(service, "build_report", side_effect=AssertionError("rebuilt aggregate")):
                        actual = self.read_snapshot(period=period, **params)
                    self.assertEqual(actual, expected)
            self.assertEqual(self.read_snapshot(period=period, iacuc="Z2"), baseline(iacuc="Z2"))
            for invalid in (
                {"page": True},
                {"page": 0},
                {"section": "unknown"},
                {"section": []},
                {"section": "\ud800"},
            ):
                with self.assertRaisesRegex(ValueError, "分表和页码"):
                    self.read_snapshot(period=period, **invalid)

    def test_filtered_year_skips_unrelated_balances_but_keeps_prior_checks_options_and_versions(self):
        invalidate_data_cache_prefixes("husbandry_page::")
        self.addCleanup(invalidate_data_cache_prefixes, "husbandry_page::")
        prior = draft("prior", month="2026-12", pi="原负责人", opening=8, cages=2, updatedAt="v")
        prior["rows"][0]["date"] = "2026-12-01"
        prior["husbandry"] = {"status": "confirmed", "at": "v"}
        chosen = draft("selected", pi="现负责人", opening=7, cages=2, updatedAt="v")
        other = draft("excluded", pi="其他负责人", iacuc="A-0", updatedAt="v")
        with self.conn:
            for sheet in (prior, other, chosen):
                insert_quantity_sheet(self.conn, sheet, quantity_sheet_db_values(sheet))
        params = dict(period="2027", pi="现负责人", section="projects")
        expected = service.snapshot(self.conn, params)
        with patch.object(service, "ledger", wraps=service.ledger) as expand:
            result = self.read_snapshot(**params)
        self.assertCountEqual([call.args[0]["id"] for call in expand.call_args_list], ["selected", "prior"])
        self.assertEqual(result, expected)
        [row] = section(result, "projects")["rows"]
        self.assertIn("期初只数与上月确认结余不一致", row["status"])
        self.assertIn("其他负责人", {item["value"] for item in result["options"]["pi"]})
        daily = {**params, "section": "daily"}
        self.assertEqual(self.read_snapshot(**daily), service.snapshot(self.conn, daily))
        another = {**params, "pi": "其他负责人"}
        with patch.object(page_cache, "sheet_header", side_effect=AssertionError("rebuilt identical index")):
            self.assertEqual(self.read_snapshot(**another), service.snapshot(self.conn, another))
        with self.conn:
            self.conn.execute(
                "UPDATE quantity_sheets SET payload=json_set(payload,'$.rows[0].cageCount',4) WHERE id='excluded'"
            )
        changed = self.read_snapshot(**params)
        self.assertNotEqual(changed["version"], result["version"])
        self.assertEqual(changed, service.snapshot(self.conn, params))
        with self.conn:
            duplicate = draft("duplicate", pi="原负责人", updatedAt="v")
            insert_quantity_sheet(self.conn, duplicate, quantity_sheet_db_values(duplicate))
        compared = self.read_snapshot(**params)
        self.assertEqual(compared, service.snapshot(self.conn, params))
        self.assertIn("同房间同伦理有多张表", section(compared, "projects")["rows"][0]["status"])

    def test_concurrent_pages_share_one_calculation_but_each_reads_its_own_snapshot(self):
        invalidate_data_cache_prefixes("husbandry_page::")
        self.addCleanup(invalidate_data_cache_prefixes, "husbandry_page::")
        self.register(self.batch(), actual=17)
        sheet = draft("reader", updatedAt="same")
        with self.conn:
            insert_quantity_sheet(self.conn, sheet, quantity_sheet_db_values(sheet))
        path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "readers.sqlite"
        with closing(sqlite3.connect(path)) as dest:
            self.conn.backup(dest)
        sections = ("arrivals", "overview", "daily", "arrivals")
        gate = Barrier(len(sections))

        def fetch(name):
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as reader:
                reader.row_factory = sqlite3.Row
                reader.execute("PRAGMA query_only=ON")
                reader.execute("BEGIN")
                gate.wait(timeout=10)
                return service.snapshot(reader, {"period": MONTH, "section": name})

        with (
            patch.object(service, "build_report", wraps=service.build_report) as build,
            patch.object(repository, "batches", wraps=repository.batches) as batches,
            ThreadPoolExecutor(max_workers=len(sections)) as pool,
        ):
            results = list(pool.map(fetch, sections))
        self.assertEqual(batches.call_count, len(sections))
        self.assertEqual(build.call_count, 1)
        for name, result in zip(sections, results, strict=True):
            self.assertEqual(result, service.snapshot(self.conn, {"period": MONTH, "section": name}))
        section(results[0], "arrivals")["rows"].clear()
        self.assertTrue(section(results[-1], "arrivals")["rows"])

    def test_page_key_includes_sheet_contents_comparison_month_and_today_with_unchanged_timestamps(self):
        prior = draft("previous", month="2026-12", updatedAt="same")
        prior["rows"] = [{"date": "2026-12-01", "animalCount": 5, "cageCount": 1}]
        current = draft("current", opening=4, cages=1, updatedAt="same")
        with self.conn:
            for sheet in (prior, current):
                insert_quantity_sheet(self.conn, sheet, quantity_sheet_db_values(sheet))
        first = self.read_snapshot()
        for identity in ("previous", "current"):
            with self.conn:
                self.conn.execute(
                    "UPDATE quantity_sheets SET payload=json_set(payload,'$.rows[0].cageCount',5) WHERE id=?",
                    (identity,),
                )
            changed = self.read_snapshot()
            self.assertNotEqual(changed["version"], first["version"])
            self.assertEqual(changed, service.snapshot(self.conn, {"period": MONTH}))
            first = changed
        self.as_of = "2027-02-16"
        self.assertEqual(self.read_snapshot()["today"], self.as_of)
        with self.conn:
            self.conn.execute("UPDATE quantity_sheets SET payload=CAST(payload AS BLOB) WHERE id='current'")
        with patch.object(page_cache, "cache_get", side_effect=AssertionError("legacy page cache")):
            self.assertEqual(self.read_snapshot(), service.snapshot(self.conn, {"period": MONTH}))

    def test_deep_receipt_pages_preserve_duplicate_ids_month_boundaries_and_review_metadata(self):
        invalidate_data_cache_prefixes("husbandry_page::")
        self.addCleanup(invalidate_data_cache_prefixes, "husbandry_page::")
        for index in range(1, 56):
            # Legacy split deliveries can share a receipt id. Position still distinguishes their quantities.
            self.batch(
                index,
                quantity=100,
                receipts=[
                    {"id": "repeat", "actualReceiptDate": "2027-01-06", "actualQuantity": 37},
                    {"id": "repeat", "actualReceiptDate": "2027-01-07", "actualQuantity": 50},
                    {"id": "last", "actualReceiptDate": "2027-02-03", "actualQuantity": 13},
                ],
            )
        rabbit = self.batch(56, roomName="兔一室", species="rabbit")
        self.register(rabbit, actual=7)
        self.batch(57, receipts=[])
        sheet = draft("project-issue", updatedAt="v1")
        with self.conn:
            insert_quantity_sheet(self.conn, sheet, quantity_sheet_db_values(sheet))

        report = self.read_snapshot(period="2027")
        self.assertEqual(report["undatedReceipts"], 1)
        for key in ("arrivals", "issues", "deliveries"):
            rows = []
            for page in range(1, section(report, key)["total"] // report["pageSize"] + 3):
                params = {"period": "2027", "section": key, "page": page}
                expected = service.snapshot(self.conn, params)
                with (
                    patch.object(service, "build_report", side_effect=AssertionError("rebuilt the entire year")),
                    patch.object(projection._SourceBlocks, "__iter__", side_effect=AssertionError("read all receipts")),
                ):
                    actual = self.read_snapshot(**params)
                self.assertEqual(actual, expected)
                rows.extend(section(actual, key)["rows"])
            self.assertEqual(len(rows), section(report, key)["total"])
            if key == "deliveries":
                self.assertEqual(sum(r["delivered"] for r in rows), 5507)
                self.assertFalse(any("revision" in r for r in rows))
                continue
            self.assertTrue(any(row.get("revision") and row["remaining"] == 7 for row in rows))
            if key == "arrivals":
                self.assertEqual(sum(row["quantity"] or 0 for row in rows), 5507)
            else:
                self.assertEqual(rows[-1]["period"], "日期待核")

    def test_unpacked_issue_pages_are_independent_and_large_inputs_bypass_reuse(self):
        for i in range(55):
            self.batch(i + 1, receipts=[])
        self.read_snapshot()
        for page in (1, 2):
            body = {"period": MONTH, "section": "issues", "page": page}
            current = self.read_snapshot(**body)
            expected = service.snapshot(self.conn, body)
            self.assertEqual(current, expected)
            section(current, "issues")["rows"].clear()
            with patch.object(service, "build_report", side_effect=AssertionError("repeat page")):
                self.assertEqual(self.read_snapshot(**body), expected)
        with patch.object(page_cache, "CACHE_MAX_ITEM_BYTES", 95):
            records = [json.dumps({"k": "a" * n}) for n in (1, 80, 2)]
            key, payloads = page_cache.sheet_inputs(records)
            self.assertIsNone(key)
            self.assertEqual(list(payloads), records)
            invalidate_data_cache_prefixes("husbandry_page::")
            with patch.object(service, "build_report", wraps=service.build_report) as build:
                self.assertEqual(self.read_snapshot(), self.read_snapshot())
                self.assertEqual(build.call_count, 2)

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

    def test_unfinished_rounds_only_contribute_physical_deliveries_until_complete(self):
        def actual(number, date, quantity):
            return {"id": f"r{number}", "actualReceiptDate": date, "actualQuantity": quantity}

        def pending(index=1, **overrides):
            values = {
                "status": "pending_print",
                "quantity": 100,
                "receivedQuantity": 37,
                "remainingQuantity": 63,
                "receipts": [actual(1, "2027-01-06", 37)],
                "finalCardCount": 20,
            }
            return self.batch(index, **(values | overrides))

        pending()
        pending(2, intakePurpose="direct_sampling")
        pending(3, status="cancelled")
        pending(4, receipts=[actual(1, "2027-01-06", 0)])
        pending(5, receipts=[actual(1, "2027-02-16", 37)])
        pending(6, receipts=[actual(1, "", 37)])
        self.assertEqual(self.candidates(), [])

        def view():
            response = self.read_snapshot(section="deliveries", period="2027")
            self.assertEqual(response, self.read_snapshot(section="deliveries", period="2027"))
            self.assertEqual(response, self.report("deliveries", period="2027"))
            return response

        def summary(response):
            return next(
                r for r in section(response, "overview")["rows"] if r["facility"] == "all" and r["period"] == "2027"
            )

        before = view()
        first = summary(before)
        self.assertEqual(
            (first["deliveryCount"], first["delivered"], first["openDeliveries"], first["receiptCount"]), (1, 37, 1, 0)
        )
        self.assertIsNone(first["received"])
        self.assertIsNone(first["moved"])
        self.assertEqual(section(before, "arrivals")["total"], 0)
        self.assertEqual(section(before, "issues")["total"], 0)
        self.assertEqual(section(before, "deliveries")["rows"][0]["status"], "尚未收齐")
        self.assertEqual(section(self.read_snapshot(section="deliveries", pi="其他项目"), "deliveries")["total"], 0)
        rounds = [actual(1, "2027-01-06", 37), actual(2, "2027-02-01", 50)]
        pending(status="printed", receipts=rounds, receivedQuantity=87, remainingQuantity=13)
        partial = view()
        self.assertNotEqual(before["version"], partial["version"])
        with self.assertRaises(StaleWriteError):
            service.snapshot(self.conn, {"period": "2027", "version": before["version"]}, export=True)
        self.assertEqual([row["delivered"] for row in section(partial, "deliveries")["rows"]], [37, 50])
        self.assertEqual((summary(partial)["deliveryOrders"], summary(partial)["delivered"]), (1, 87))
        self.assertEqual(self.candidates(), [])
        rounds.append(actual(3, "2027-02-12", 13))
        complete = pending(status="received", receipts=rounds, receivedQuantity=100, remainingQuantity=0)
        self.register(complete, r1=37, r2=50, r3=13)
        after = view()
        row = summary(after)
        self.assertEqual(
            (row["deliveryCount"], row["deliveryOrders"], row["delivered"], row["openDeliveries"]), (3, 1, 100, 0)
        )
        self.assertEqual((row["receiptCount"], row["received"], row["verifiedDeliveries"]), (3, 100, 3))
        self.assertEqual([r["delivered"] for r in section(after, "deliveries")["rows"]], [37, 50, 13])
        exported = service.snapshot(self.conn, {"period": "2027", "version": after["version"]}, export=True)
        self.assertEqual(section(after, "deliveries")["rows"], list(section(exported, "deliveries")["rows"]))
        # Even if the upstream timestamp is reused, actual versus certified must be independently visible.
        rounds[-1]["actualQuantity"] = 12
        pending(status="received", receipts=rounds, receivedQuantity=99, remainingQuantity=0)
        different = view()
        self.assertNotEqual(after["version"], different["version"])
        self.assertEqual(
            (summary(different)["deliveryMismatches"], summary(different)["delivered"], summary(different)["received"]),
            (1, 99, 100),
        )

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

    def test_single_housing_is_limited_to_island_rabbits_monkeys_and_dogs_in_animal_units(self):
        for key, facility, species, expected in (
            ("dog", "bioisland", "dog", 4),
            ("monkeys", "bioisland", "monkey", 4),
            ("pig", "bioisland", "pig", None),
            ("guinea", "bioisland", "guinea_pig", None),
            ("other", "zhujiang", "rabbit", None),
        ):
            with self.subTest(room=key):
                with self.conn:
                    self.add_room(key, key, facility, species)
                record = draft(key, roomId=key, billingUnit="animal_day", opening=4, cages=None)
                self.assertEqual(self.save(record)["rows"][0]["cageCount"], expected)
        cages_only = draft(roomId="room-rabbit", animalDetailEnabled=False, opening=4, cages=None)
        self.assertIsNone(self.save(cages_only)["rows"][0]["cageCount"])

    def test_single_housing_requires_a_known_balance_and_keeps_explicit_zero_and_mirrors(self):
        record = draft(
            roomId="room-monkey",
            billingUnit="animal_day",
            opening=None,
            cages=None,
            rows=[
                {"date": "02", "addedCount": 3},
                {"date": "03", "animalCount": 4, "cageCount": 0},
                {"date": "04", "notes": "检查"},
                {"date": "05", "removedCount": 1},
                {"date": "06", "removedCount": 5},
                {"date": "07", "addedCount": 1},
                {"date": "08", "animalCount": 2},
                {"date": "09", "addedCount": 1, "transferSourceSheetId": "prior"},
                {"date": "10", "removedCount": 1},
            ],
        )
        saved = self.save(record)
        self.assertEqual([r["cageCount"] for r in saved["rows"]], [None, None, 0, None, 3, None, None, 2, None, None])

    def test_island_conversion_fills_missing_cages_before_confirmation_and_reports_remain_read_only(self):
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
        self.assertEqual(self.check(record)["cages"], 0)
        saved = self.confirm(record)
        self.assertEqual([r["cageCount"] for r in saved["rows"]], [6, 8, 2, 0])
        self.assertEqual((saved["husbandry"]["animals"], saved["husbandry"]["cages"]), (0, 0))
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
