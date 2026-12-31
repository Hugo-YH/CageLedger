import copy
import hashlib
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from io import BytesIO
from pathlib import Path
from unittest.mock import Mock, patch
from xml.etree import ElementTree
from zipfile import ZipFile

from openpyxl import load_workbook

from server_app.domains.intake.strain_standard import standardize_strain, supplier_full_name
from server_app.domains.reception import (
    application_projection,
    certificate_service,
    repository,
    routes,
    service,
    workbook,
)
from server_app.legacy import initialize_schema
from server_app.repositories.audit_storage import read_payload
from server_app.repositories.entities import upsert_intake_batch
from server_app.repositories.person_names import split_person_names
from server_app.shared.concurrency import StaleWriteError
from server_app.shared.sqlite import ClosingConnection
from tests.test_intake_summary import reservation

ACTOR = {"id": "admin", "username": "admin", "displayName": "系统管理员", "role": "admin"}


class ReceptionTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        initialize_schema(self.conn)
        self.addCleanup(self.conn.close)
        self.index = {
            "source": "database",
            "updatedAt": "2026-10-31",
            "items": [
                {
                    "iacuc": "Z2026001",
                    "pi": "申请负责人；共同负责人",
                    "owner": "申请实验人",
                    "project": "申请项目",
                    "funding": "申请项目来源",
                    "fundCode": "0000123456789",
                    "projectEndDate": "2027-10-31",
                }
            ],
        }
        self.patcher = patch.object(repository, "read_iacuc_index", side_effect=lambda *_: self.index)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)
        self.batch = reservation(
            status="received",
            quantity=20,
            sex="雄性/雌性",
            receipts=[{"actualReceiptDate": "2026-10-30", "cardCount": 4}],
            recognition={"sources": [{"kind": "husbandry", "maleQuantity": 12, "femaleQuantity": 8}]},
        )
        self.put(self.batch)

    def put(self, batch):
        upsert_intake_batch(self.conn, batch)
        self.conn.commit()

    def listed(self, **query):
        return service.list_records(self.conn, ACTOR, {key: [value] for key, value in query.items()})

    def body(self):
        result = self.listed()
        return {
            "ids": [item["id"] for item in result["items"]],
            "expectedVersions": {item["id"]: item["updatedAt"] for item in result["items"]},
            "expectedApplicationVersion": result["applicationVersion"],
        }

    def test_only_received_and_project_information_never_comes_from_reservation(self):
        self.put(reservation(2, status="printed"))
        before = self.conn.total_changes
        result = self.listed()
        self.assertEqual(result["page"]["total"], 1)
        item = result["items"][0]
        for field in ("pi", "owner", "project", "funding", "fundCode", "projectEndDate"):
            self.assertEqual(item[field], self.index["items"][0][field])
        self.assertEqual(item["receiptDates"], ["2026-10-30"])
        self.assertEqual(self.conn.total_changes, before)
        self.assertNotIn("rawMessage", item)
        self.assertNotIn("recognition", item)

    def test_missing_or_ambiguous_application_stays_blank(self):
        for source_items in ([], self.index["items"] * 2):
            with self.subTest(items=len(source_items)):
                self.index["items"] = source_items
                item = self.listed()["items"][0]
                self.assertFalse(item["projectMatched"])
                self.assertEqual(item["pi"], "")
                self.assertEqual(item["owner"], "")
                self.assertEqual(item["project"], "")
                self.assertTrue(any("未唯一匹配" in message for message in item["warnings"]))

    def test_application_projection_keeps_legacy_fingerprint_and_transaction_visibility(self):
        applications = [
            self.index["items"][0],
            {"iacuc": "Z2", "pi": "甲/乙", "project": "另一项目", "extra": "not part of the version"},
        ]
        for index, item in enumerate(applications):
            self.conn.execute(
                "INSERT INTO experiment_applications (id,iacuc,imported_at,payload) VALUES (?,?,?,?)",
                (str(index), item["iacuc"], "2026-11-02", json.dumps(item)),
            )
        self.conn.commit()
        self.patcher.stop()
        items = [{key: item.get(key) for key in repository.PROJECT_FIELDS} for item in applications]
        for item in items:
            for key in ("pi", "owner"):
                item[f"_{key}People"] = list(split_person_names(item.get(key)))
        expected = json.dumps(items, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        with patch.object(repository, "read_iacuc_index", side_effect=AssertionError("full index must not be loaded")):
            source = repository.context(self.conn)
            self.assertEqual(source["json"], expected)
            self.assertEqual(source["version"], hashlib.sha256(expected.encode()).hexdigest())
            self.assertEqual((source["source"], source["updatedAt"]), ("database", "2026-11-02"))
            self.conn.execute("UPDATE experiment_applications SET payload=? WHERE id='1'", (json.dumps({"pi": "丙"}),))
            self.assertNotEqual(repository.context(self.conn)["version"], source["version"])
            self.conn.rollback()
            self.assertEqual(repository.context(self.conn), source)

    def test_compact_and_oversized_project_reads_preserve_order_and_exact_version(self):
        items = [{"iacuc": "Z9", "project": "一行\n下一行\x00", "pi": "甲"}, {"iacuc": "Z1", "project": "短标题"}]
        for i, item in enumerate(items):
            self.conn.execute(
                "INSERT INTO experiment_applications(id,iacuc,imported_at,payload) VALUES(?,?,?,?)",
                (str(i), item["iacuc"], f"2026-11-0{2 - i}", json.dumps(item)),
            )
        for title in ("短标题", "长" * 4096):
            items[1]["project"] = title
            self.conn.execute("UPDATE experiment_applications SET payload=? WHERE id='1'", (json.dumps(items[1]),))
            source = repository.context(self.conn, purpose="list")
            self.assertEqual(source["updatedAt"], "2026-11-02")
            self.assertEqual((source["json"], source["version"]), application_projection.encode_items(items))

    def test_projection_reuse_keeps_current_content_metadata_and_database_isolation(self):
        application_projection._cached_rows.cache_clear()
        self.addCleanup(application_projection._cached_rows.cache_clear)
        item = self.index["items"][0]
        self.conn.execute(
            "INSERT INTO experiment_applications(id,iacuc,imported_at,payload) VALUES(?,?,?,?)",
            ("application", item["iacuc"], "2026-11-01", json.dumps(item)),
        )
        self.conn.commit()
        with patch.object(application_projection, "_encode_rows", wraps=application_projection._encode_rows) as encode:
            source = repository.context(self.conn)
            self.assertEqual(repository.context(self.conn), source)
            self.assertEqual(encode.call_count, 1)
            self.conn.execute("UPDATE experiment_applications SET imported_at='2026-11-02'")
            current = repository.context(self.conn)
            self.assertEqual(current["version"], source["version"])
            self.assertEqual(current["updatedAt"], "2026-11-02")
            self.assertEqual(encode.call_count, 1)
            self.conn.rollback()
        with closing(sqlite3.connect(":memory:")) as other, other:
            other.row_factory = sqlite3.Row
            initialize_schema(other)
            other.execute(
                "INSERT INTO experiment_applications(id,iacuc,imported_at,payload) VALUES(?,?,?,?)",
                ("application", item["iacuc"], "2026-11-01", json.dumps({**item, "project": "另一数据库"})),
            )
            self.assertNotEqual(repository.context(other)["version"], source["version"])
        self.assertEqual(repository.context(self.conn), source)
        with (
            patch.object(application_projection, "MAX_CACHED_CHARACTERS", 0),
            patch.object(
                application_projection, "_cached_rows", side_effect=AssertionError("oversized source retained")
            ),
        ):
            self.assertEqual(repository.context(self.conn), source)

    def test_queries_keep_global_dates_filters_and_order_without_unneeded_date_work(self):
        for number in range(2, 15):
            self.put(
                reservation(
                    number,
                    status="received",
                    iacuc="unmatched" if number % 2 else "Z2026001",
                    quantity=number,
                    receipts=[{"actualReceiptDate": "2026-10-29"}] if number % 3 else [],
                    intakeDate="2026-10-28" if number % 4 else "",
                )
            )
        source = repository.context(self.conn)
        for filters in (
            {},
            {"receiptDate": ["2026-10-29"]},
            {"receiptDate": [""]},
            {"pi": ["共同负责人"]},
            {"projectMatched": ["false"]},
        ):
            for sort in ("receiptDate", "batchNo", "quantity", "owner"):
                with self.subTest(filters=filters, sort=sort):
                    params = service.parameters(
                        {"columnFilters": [json.dumps(filters)], "sortKey": [sort], "limit": ["3"], "offset": ["2"]}
                    )
                    rows, total = repository.page(self.conn, source, params)
                    where, values = repository.clause(filters, conn=self.conn)
                    order = (
                        "(SELECT max(value) FROM json_each(d.dates))"
                        if sort == "receiptDate"
                        else repository.FIELDS[sort]
                    )
                    original = repository.BASE + "SELECT b.id" + repository.JOIN + " WHERE " + where
                    expected = self.conn.execute(
                        original + f" ORDER BY {order} DESC,b.id ASC", [source["json"], *values]
                    ).fetchall()
                    self.assertEqual(total, len(expected))
                    self.assertEqual([row["id"] for row in rows], [row["id"] for row in expected[2:5]])

        # SQLite authorizes column access during compilation. Non-date operations
        # must not even reference intake_date through the materialized date CTE.
        def without_date_column(action, table, column, *_):
            return (
                sqlite3.SQLITE_DENY
                if action == sqlite3.SQLITE_READ and table == "intake_batches" and column == "intake_date"
                else sqlite3.SQLITE_OK
            )

        self.conn.set_authorizer(without_date_column)
        try:
            rows = repository.selected(self.conn, source, [self.batch["id"]])
            self.assertEqual([row["id"] for row in rows], [self.batch["id"]])
            self.assertTrue(repository.filter_options(self.conn, "supplier", {}))
            self.assertEqual(repository.page(self.conn, source, service.parameters({"sortKey": ["batchNo"]}))[1], 14)
        finally:
            self.conn.set_authorizer(None)

    def test_indexed_people_and_dates_match_the_full_project_join_for_each_page(self):
        projects = [
            {"iacuc": " Z2026001 ", "pi": "甲/甲、乙", "owner": "一，二"},
            {"iacuc": "z2", "pi": "重复甲", "owner": "一"},
            {"iacuc": "Z2 ", "pi": "重复乙", "owner": "二"},
            {"iacuc": "é3", "pi": "乙；丙", "owner": "二｜三"},
            {"iacuc": "É3", "pi": "丁", "owner": "四"},
            {"iacuc": "项目5", "pi": None, "owner": "三"},
            {"iacuc": "\tZ6", "pi": "不去掉制表符"},
            {"iacuc": "", "pi": "空编号"},
        ]
        self.conn.executemany(
            "INSERT INTO experiment_applications(id,iacuc,imported_at,payload) VALUES (?,'ignored','same',?)",
            [(str(i), json.dumps(item)) for i, item in enumerate(projects)],
        )
        for i, code in enumerate(("Z2", " é3 ", "É3", "项目5", "空缺", "", "Z6", "z2026001"), 2):
            receipts = [
                {"actualReceiptDate": date}
                for date in (["2024-02-29", "2026-02-29", "2024-02-28", "2024-02-29"] if i % 2 else ["2026-02-29"])
            ]
            self.put(reservation(i, iacuc=code, status="received", receipts=receipts))
        source = repository.context(self.conn)
        self.assertIsNotNone(source["lookup"])
        with self.assertRaises(TypeError):
            source["lookup"]["Z2"] = None
        legacy = {**source, "lookup": None}
        self.put(reservation(10, status="printed"))
        body = self.body()
        ids = [*reversed(body["ids"]), "summary-10", "unknown"]

        def selected(projection):
            rows = repository.selected(self.conn, projection, ids)
            return {row["id"]: dict(row) for row in rows}

        expected_rows = selected(legacy)
        self.assertEqual(set(expected_rows), set(body["ids"]))
        with patch.object(repository, "context", return_value=legacy):
            expected_preview = service.preview(self.conn, ACTOR, body)
            expected_detail = certificate_service.detail(self.conn, ACTOR, self.batch["id"])
        with patch.object(repository, "query_source", side_effect=AssertionError("unexpected full project join")):
            self.assertEqual(selected(source), expected_rows)
            self.assertEqual(service.preview(self.conn, ACTOR, body), expected_preview)
            self.assertEqual(certificate_service.detail(self.conn, ACTOR, self.batch["id"]), expected_detail)
        for filters in (
            {},
            {"pi": ["乙"]},
            {"owner": ["三"], "pi": ["甲", "乙"]},
            {"projectMatched": ["true"]},
            {"projectMatched": ["false"]},
            {"projectMatched": ["true", "false"]},
            {"projectMatched": ["false"], "owner": ["二"]},
            {"pi": [""]},
            {"receiptDate": ["2024-02-28", "2024-02-29"]},
            {"receiptDate": ["2026-10-12"], "owner": ["二"]},
        ):
            for column in ("pi", "owner", "projectMatched", "receiptDate", "supplier"):
                with self.subTest(column=column, filters=filters):
                    with patch.object(repository, "context", return_value=legacy):
                        expected = repository.filter_options(self.conn, column, filters)
                    self.assertEqual(repository.filter_options(self.conn, column, filters), expected)
            for sort in ("receiptDate", "pi", "owner", "projectMatched", "batchNo"):
                for offset in (0, 2, 100):
                    with self.subTest(sort=sort, offset=offset, filters=filters):
                        query = dict(
                            limit="3",
                            offset=str(offset),
                            columnFilters=json.dumps(filters),
                            sortKey=sort,
                            sortDir="asc" if offset else "desc",
                        )
                        with patch.object(repository, "context", return_value=legacy):
                            expected = self.listed(**query)
                        self.assertEqual(self.listed(**query), expected)
                        if offset == 100:
                            self.assertEqual(expected["items"], [])
                            self.assertEqual(
                                expected["page"]["total"], self.listed(**{**query, "offset": "0"})["page"]["total"]
                            )
        full = self.listed(limit="30", sortKey="receiptDate")
        self.assertEqual(
            [row["receiptDates"][-1] for row in full["items"]], ["2026-10-30"] + ["2026-10-12"] * 4 + ["2024-02-29"] * 4
        )
        self.assertNotIn("重复", json.dumps(full, ensure_ascii=False))
        self.assertEqual(len(repository.filter_options(self.conn, "pi", {})), 4)
        with self.conn:
            self.conn.execute(
                """UPDATE experiment_applications SET payload=json_set(payload,'$.pi','新负责人') WHERE id='0'"""
            )
        self.assertNotEqual(self.listed()["applicationVersion"], source["version"])
        with self.assertRaises(StaleWriteError):
            service.preview(self.conn, ACTOR, body)
        self.assertEqual(self.listed(columnFilters=json.dumps({"pi": ["新负责人"]}))["page"]["total"], 2)

    def test_non_text_project_codes_keep_sqlite_scalar_matching(self):
        self.conn.execute("""INSERT INTO experiment_applications(id,iacuc,imported_at,payload)
                           VALUES ('n','ignored','now','{"iacuc":123,"pi":"旧编号"}')""")
        self.put(reservation(2, status="received", iacuc="123"))
        self.assertIsNone(repository.context(self.conn)["lookup"])
        result = self.listed(columnFilters=json.dumps({"pi": ["旧编号"]}))
        self.assertEqual([row["iacuc"] for row in result["items"]], ["123"])

    def test_person_options_skip_export_encoding_and_do_not_hide_changes_with_the_same_stamp(self):
        application_projection._cached_rows.cache_clear()
        self.addCleanup(application_projection._cached_rows.cache_clear)
        item = self.index["items"][0]
        with self.conn:
            self.conn.execute(
                "INSERT INTO experiment_applications(id,iacuc,imported_at,payload) VALUES (?,?,?,?)",
                ("app", item["iacuc"], "same", json.dumps(item)),
            )

        def names():
            return {row["value"] for row in repository.filter_options(self.conn, "pi", {})}

        with patch.object(application_projection, "_encode_rows", wraps=application_projection._encode_rows) as encode:
            self.assertEqual(names(), {"申请负责人", "共同负责人"})
            self.assertEqual(repository.filter_options(self.conn, "projectMatched", {})[0]["value"], "true")
            encode.assert_not_called()
            first = self.listed()
            self.assertEqual(encode.call_count, 1)
            self.conn.execute("UPDATE experiment_applications SET payload=json_set(payload,'$.pi','新负责人')")
            self.assertEqual(names(), {"新负责人"})
            self.assertEqual(encode.call_count, 1)
            changed = self.listed()
            self.assertNotEqual(changed["applicationVersion"], first["applicationVersion"])
            self.conn.rollback()
            self.assertEqual(names(), {"申请负责人", "共同负责人"})
            self.assertEqual(self.listed(), first)
            self.assertEqual(encode.call_count, 2)

    def test_registration_version_check_skips_the_read_side_lookup(self):
        application_projection._cached_rows.cache_clear()
        self.addCleanup(application_projection._cached_rows.cache_clear)
        item = self.index["items"][0]
        self.conn.execute(
            "INSERT INTO experiment_applications(id,iacuc,imported_at,payload) VALUES (?,?,?,?)",
            ("app", item["iacuc"], "same", json.dumps(item)),
        )
        with patch.object(application_projection, "_unique_projects", side_effect=AssertionError("unneeded lookup")):
            version = repository.context(self.conn, purpose="version")["version"]
            self.conn.execute("UPDATE experiment_applications SET payload=json_set(payload,'$.pi','更新')")
            self.assertNotEqual(repository.context(self.conn, purpose="version")["version"], version)
        self.assertEqual(version, application_projection.encode_items([item])[1])
        self.assertEqual(self.listed()["items"][0]["pi"], "更新")

    def test_strain_options_and_pages_use_display_names_including_legacy_aliases(self):
        self.batch.update(strainStandard=" C57BL/6J ", strainRaw="ICR")
        self.put(self.batch)
        self.put(reservation(2, status="received", strainStandard="", strainRaw="c57"))
        self.put(reservation(3, status="received", strainStandard="ICR"))
        self.put(reservation(4, status="received", strainStandard=None, strainRaw="未收录的新动物品系"))
        self.put(reservation(5, status="received", strainStandard="ICR", supplier="其他单位"))
        self.put(reservation(6, status="printed", strainStandard="ICR"))
        filters = {"supplier": [self.batch["supplier"]], "strain": ["C57BL/6J"]}
        options = service.options(self.conn, ACTOR, {"column": ["strain"], "columnFilters": [json.dumps(filters)]})
        self.assertEqual(
            options["items"],
            [
                {"value": "", "label": "未填写", "count": 1},
                {"value": "C57BL/6J", "label": "C57BL/6J", "count": 2},
                {"value": "ICR", "label": "ICR", "count": 1},
            ],
        )
        second = self.listed(columnFilters=json.dumps(filters), limit="1", offset="1")
        self.assertEqual(second["page"]["total"], 2)
        self.assertEqual([(item["id"], item["strain"]) for item in second["items"]], [("summary-2", "C57BL/6J")])
        filters["strain"] = ["ICR", ""]
        ordered = self.listed(columnFilters=json.dumps(filters), sortKey="strain", sortDir="asc")
        self.assertEqual([item["id"] for item in ordered["items"]], ["summary-4", "summary-3"])
        self.assertEqual(
            repository.filter_options(self.conn, "pi", filters),
            [{"value": name, "label": name, "count": 2} for name in sorted(["申请负责人", "共同负责人"])],
        )

    def test_authoritative_individual_people_filters_and_scoped_options(self):
        filters = json.dumps({"pi": ["共同负责人"]})
        self.assertEqual(self.listed(columnFilters=filters)["page"]["total"], 1)
        self.assertEqual(self.listed(columnFilters=json.dumps({"pi": ["预约人"]}))["page"]["total"], 0)
        values = service.options(self.conn, ACTOR, {"column": ["pi"], "columnFilters": [filters]})
        self.assertEqual({item["value"] for item in values["items"]}, {"申请负责人", "共同负责人"})
        self.assertEqual(self.listed(columnFilters=json.dumps({"batchNo": ["' OR 1=1 --"]}))["page"]["total"], 0)

    def test_filter_options_only_read_applications_when_the_column_or_active_filter_uses_them(self):
        other_supplier = "其他合成供应商"
        self.put(reservation(2, status="received", iacuc="Z2026999", supplier=other_supplier))
        primary_supplier = self.batch["supplier"]

        def options(column, filters):
            query = {"column": [column], "columnFilters": [json.dumps(filters)], "sortKey": ["pi"]}
            return {item["value"]: item["count"] for item in service.options(self.conn, ACTOR, query)["items"]}

        with patch.object(repository, "context", side_effect=AssertionError("unexpected application index read")):
            self.assertEqual(options("supplier", {"pi": []}), {primary_supplier: 1, other_supplier: 1})
            self.assertEqual(options("receiptDate", {"supplier": [primary_supplier]}), {"2026-10-30": 1})

        self.assertEqual(options("supplier", {"pi": ["共同负责人"]}), {primary_supplier: 1})
        self.assertEqual(options("supplier", {"owner": ["申请实验人"]}), {primary_supplier: 1})
        self.assertEqual(options("supplier", {"projectMatched": ["false"]}), {other_supplier: 1})
        self.assertEqual(options("projectMatched", {"supplier": [primary_supplier]}), {"true": 1})

    def test_empty_iacuc_cannot_match_an_empty_application(self):
        self.batch["iacuc"] = ""
        self.index["items"][0]["iacuc"] = ""
        self.put(self.batch)
        item = self.listed()["items"][0]
        self.assertFalse(item["projectMatched"])
        self.assertEqual(item["pi"], "")

    def test_pagination_dates_empty_filter_and_counts_match(self):
        self.put(reservation(2, status="received", intakeDate="", receipts=[]))
        result = self.listed(limit="1")
        self.assertEqual((len(result["items"]), result["page"]["total"], result["page"]["hasMore"]), (1, 2, True))
        options = service.options(self.conn, ACTOR, {"column": ["receiptDate"]})
        self.assertEqual({item["value"] for item in options["items"]}, {"", "2026-10-30"})
        self.assertEqual(self.listed(columnFilters=json.dumps({"receiptDate": [""]}))["page"]["total"], 1)
        self.assertEqual(self.listed(columnFilters=json.dumps({"receiptDate": ["", "2026-10-30"]}))["page"]["total"], 2)

    def test_split_receipts_prefill_each_delivery_even_on_same_day(self):
        self.put(
            {
                **self.batch,
                "receivedQuantity": 20,
                "remainingQuantity": 0,
                "receipts": [
                    {"id": "r1", "actualReceiptDate": "2026-10-30", "actualQuantity": 7},
                    {"id": "r2", "actualReceiptDate": "2026-10-30", "actualQuantity": 13},
                ],
            }
        )
        preview = service.preview(self.conn, ACTOR, self.body())
        self.assertEqual(
            [(r["receiptId"], r["actualReceiptDate"], r["quantity"], r["sex"]) for r in preview["rows"]],
            [("r1", "2026-10-30", 7, self.batch["sex"]), ("r2", "2026-10-30", 13, self.batch["sex"])],
        )
        self.assertEqual(preview["rowCount"], 2)
        self.assertEqual(preview["items"][0]["receipts"][0]["actualQuantity"], 7)
        book = load_workbook(BytesIO(workbook.generate(preview)))
        self.addCleanup(book.close)
        sheet = book["接收登记"]
        self.assertEqual([sheet["P4"].value, sheet["P5"].value], [7, 13])
        self.assertEqual([sheet[f"H{i}"].value.date().isoformat() for i in (4, 5)], ["2026-10-30"] * 2)
        self.assertIn("按各次到货预填数量", book["导出说明"]["A3"].value)

    def test_preview_splits_only_explicit_consistent_sex_quantities(self):
        document = service.preview(self.conn, ACTOR, self.body())
        self.assertEqual(document["rowCount"], 2)
        self.assertEqual([(line["sex"], line["quantity"]) for line in document["rows"]], [("雄性", 12), ("雌性", 8)])
        self.assertEqual(sum(line["quantity"] for line in document["rows"]), 20)
        self.assertEqual(document["rows"][0]["project"]["owner"], "申请实验人")
        self.batch["quantity"] = 30
        self.put(self.batch)
        document = service.preview(self.conn, ACTOR, self.body())
        self.assertEqual(document["rowCount"], 1)
        self.assertEqual(document["rows"][0]["quantity"], 30)
        self.assertTrue(any("无法唯一确认" in warning for warning in document["warnings"]))

    def test_multiple_receipts_do_not_duplicate_total_or_use_planned_date(self):
        for receipts in ([{"actualReceiptDate": "2026-10-29"}, {"actualReceiptDate": "2026-10-30"}],):
            with self.subTest(receipts=receipts):
                self.batch["receipts"] = receipts
                self.put(self.batch)
                document = service.preview(self.conn, ACTOR, self.body())
                self.assertTrue(all(line["actualReceiptDate"] == "" for line in document["rows"]))
                self.assertEqual(sum(line["quantity"] for line in document["rows"]), 20)

    def test_original_dates_are_visible_filterable_sorted_and_exported_as_unconfirmed(self):
        self.batch.update(receipts=[], intakeDate="2026-10-31")
        self.put(self.batch)
        self.put(reservation(2, status="received", intakeDate="2026-10-12", receipts=[]))
        before = self.conn.total_changes
        result = self.listed()
        self.assertEqual([item["receiptDates"] for item in result["items"]], [["2026-10-31"], ["2026-10-12"]])
        self.assertEqual(result["items"][0]["receiptDateSource"], "original")
        selected = self.listed(columnFilters=json.dumps({"receiptDate": ["2026-10-31"]}))
        self.assertEqual([item["id"] for item in selected["items"]], [self.batch["id"]])
        self.assertEqual(self.listed(columnFilters=json.dumps({"receiptDate": [""]}))["page"]["total"], 0)
        options = service.options(self.conn, ACTOR, {"column": ["receiptDate"]})
        self.assertEqual({item["value"] for item in options["items"]}, {"2026-10-31", "2026-10-12"})
        document = service.preview(self.conn, ACTOR, self.body())
        line = document["rows"][0]
        self.assertEqual(line["actualReceiptDate"], "")
        self.assertEqual(line["originalReceiptDate"], "2026-10-31")
        book = load_workbook(BytesIO(workbook.generate(document)))
        self.addCleanup(book.close)
        cell = book.worksheets[0]["H4"]
        self.assertEqual(cell.value.strftime("%Y-%m-%d"), "2026-10-31")
        self.assertEqual(cell.fill.fgColor.rgb, "FFFFEB9C")
        self.assertIn("尚未确认", cell.comment.text)
        self.assertEqual(self.conn.total_changes, before)

    def test_date_precedence_and_invalid_dates_agree_between_display_filters_and_options(self):
        cases = (
            ("2026-10-12", [{"actualReceiptDate": "2026-10-30"}, {"actualReceiptDate": ""}], ["2026-10-30"], "actual"),
            ("2026-10-12", [{"actualReceiptDate": "2026-02-30"}], ["2026-10-12"], "original"),
            ("2026-02-29", [{"actualReceiptDate": "20261030"}], [], "missing"),
            ("2024-02-29", [], ["2024-02-29"], "original"),
            ("0000-01-01", [], [], "missing"),
            ("2026-10-12", [{"actualReceiptDate": "\t2026-11-02\n"}], ["2026-10-12"], "original"),
            (" 2026-10-12 ", [{"actualReceiptDate": " 2026-11-02 "}], ["2026-11-02"], "actual"),
        )
        for original, receipts, dates, source in cases:
            with self.subTest(original=original, receipts=receipts):
                self.batch.update(intakeDate=original, receipts=receipts)
                self.put(self.batch)
                item = self.listed()["items"][0]
                self.assertEqual((item["receiptDates"], item["receiptDateSource"]), (dates, source))
                options = service.options(self.conn, ACTOR, {"column": ["receiptDate"]})
                self.assertEqual(
                    [(entry["value"], entry["count"]) for entry in options["items"]], [(dates[0] if dates else "", 1)]
                )
                self.assertEqual(
                    self.listed(columnFilters=json.dumps({"receiptDate": dates or [""]}))["page"]["total"], 1
                )
                if dates:
                    self.assertEqual(self.listed(columnFilters=json.dumps({"receiptDate": [""]}))["page"]["total"], 0)

    def test_sex_evidence_from_another_batch_is_not_reused(self):
        self.batch["recognition"]["sources"][0]["batchNo"] = "different-batch"
        self.put(self.batch)
        document = service.preview(self.conn, ACTOR, self.body())
        self.assertEqual(document["rowCount"], 1)
        self.assertEqual(document["rows"][0]["quantity"], 20)

    def test_versions_and_status_are_checked_again_before_export(self):
        original = self.body()
        changed = copy.deepcopy(original)
        changed["expectedVersions"][self.batch["id"]] = "outdated"
        with self.assertRaises(StaleWriteError):
            service.preview(self.conn, ACTOR, changed)
        self.index["items"][0]["pi"] = "新的申请负责人"
        with self.assertRaises(StaleWriteError):
            service.preview(self.conn, ACTOR, original)
        refreshed = self.body()
        self.batch["status"] = "printed"
        self.put(self.batch)
        with self.assertRaises(StaleWriteError):
            service.preview(self.conn, ACTOR, refreshed)

    def test_export_preserves_original_B_to_U_and_text_ids_and_no_formulas(self):
        self.batch.update(purchaseOrderNo="000012345678901234567890", notes='=HYPERLINK("bad")')
        self.put(self.batch)
        document = service.preview(self.conn, ACTOR, self.body())
        book = load_workbook(BytesIO(workbook.generate(document)))
        sheet = book["接收登记"]
        self.assertEqual(tuple(sheet.cell(3, column).value or "" for column in range(2, 22)), workbook.HEADERS)
        self.assertEqual(sheet["B4"].value, self.batch["purchaseOrderNo"])
        self.assertEqual(sheet["P4"].value + sheet["P5"].value, 20)
        self.assertEqual(sheet["H4"].value.date().isoformat(), "2026-10-30")
        self.assertIsNone(sheet["M4"].value)
        self.assertEqual(sheet["K4"].value, "待补充")
        self.assertEqual(sheet["L4"].value, "SPF")
        self.assertEqual(sheet["L5"].value, "SPF")
        self.assertEqual(sheet["R4"].value, "待补充")
        self.assertEqual(sheet["U4"].data_type, "s")
        self.assertEqual(sheet.max_column, 21)
        self.assertFalse(any(cell.data_type == "f" for tab in book for row in tab for cell in row))
        book.close()

    def test_registration_grade_uses_species_without_rewriting_reservation(self):
        for species, expected in (
            ("mouse", "SPF"),
            ("rat", "SPF"),
            ("小鼠", "SPF"),
            ("大鼠", "SPF"),
            ("guinea_pig", "普通级"),
            ("rabbit", "普通级"),
            ("monkey", "普通级"),
            ("dog", "普通级"),
            ("pig", "普通级"),
            ("", ""),
        ):
            with self.subTest(species=species):
                self.batch["species"] = species
                self.put(self.batch)
                before = self.conn.execute("SELECT payload FROM intake_batches").fetchone()[0]
                document = service.preview(self.conn, ACTOR, self.body())
                self.assertTrue(document["rows"])
                self.assertTrue(all(line["grade"] == expected for line in document["rows"]))
                result = load_workbook(BytesIO(workbook.generate(document)))
                self.assertEqual(result["接收登记"]["L4"].value, expected or "待补充")
                self.assertEqual(self.conn.execute("SELECT payload FROM intake_batches").fetchone()[0], before)
                result.close()

    def test_export_uses_standardized_strain_and_full_supplier_without_rewriting_batch(self):
        self.batch.update(strainRaw="c57", strainStandard="C57BL/6J", supplier="江苏集萃")
        self.put(self.batch)
        before = self.conn.execute("SELECT payload FROM intake_batches").fetchone()[0]
        document = service.preview(self.conn, ACTOR, self.body())
        result = load_workbook(BytesIO(workbook.generate(document)))
        sheet = result["接收登记"]
        self.assertEqual(sheet["J4"].value, "C57BL/6J")
        self.assertEqual(sheet["Q4"].value, "江苏集萃药康生物科技股份有限公司")
        self.assertEqual(self.listed()["items"][0]["strain"], "C57BL/6J")
        self.assertEqual(self.listed()["items"][0]["supplier"], "江苏集萃")
        self.assertEqual(self.conn.execute("SELECT payload FROM intake_batches").fetchone()[0], before)
        result.close()

    def test_export_resolves_known_strain_alias_but_does_not_guess_unknown_strain(self):
        self.batch.update(strainRaw="c57", strainStandard="")
        self.put(self.batch)
        document = service.preview(self.conn, ACTOR, self.body())
        self.assertEqual(document["rows"][0]["strain"], standardize_strain("c57"))
        self.assertTrue(document["rows"][0]["strain"])
        self.assertEqual(self.listed()["items"][0]["strain"], document["rows"][0]["strain"])
        self.batch["strainRaw"] = "未收录的新动物品系"
        self.put(self.batch)
        document = service.preview(self.conn, ACTOR, self.body())
        self.assertEqual(document["rows"][0]["strain"], "")
        self.assertEqual(self.listed()["items"][0]["strain"], "")
        result = load_workbook(BytesIO(workbook.generate(document)))
        self.assertEqual(result["接收登记"]["J4"].value, "待补充")
        result.close()

    def test_full_supplier_preserves_branches_and_unknown_names(self):
        branch = "江苏集萃药康生物科技股份有限公司常州分公司"
        self.assertEqual(supplier_full_name(branch), (branch, True))
        self.assertEqual(supplier_full_name("广东药康"), ("广东药康生物科技有限公司", True))
        self.assertEqual(supplier_full_name("未知供应单位"), ("未知供应单位", False))
        self.assertEqual(supplier_full_name("江苏集萃 新增分公司"), ("江苏集萃 新增分公司", False))

    def test_authorization_and_input_boundaries(self):
        connection = Mock()
        with self.assertRaises(PermissionError):
            service.list_records(connection, None, {})
        connection.execute.assert_not_called()
        for role in ("admin", "room_admin", "viewer"):
            self.assertEqual(service.list_records(self.conn, {**ACTOR, "role": role}, {})["page"]["total"], 1)
        for query in (
            {"limit": ["101"]},
            {"offset": ["-1"]},
            {"sortKey": ["random"]},
            {"columnFilters": ['{"unknown":[]}']},
        ):
            with self.subTest(query=query), self.assertRaises(ValueError):
                service.list_records(self.conn, ACTOR, query)
        for body in ({}, {**self.body(), "ids": [self.batch["id"]] * 201}, {**self.body(), "expectedVersions": {}}):
            with self.subTest(body=body), self.assertRaises(ValueError):
                service.preview(self.conn, ACTOR, body)

    def test_excel_uses_original_registration_styles_and_clean_template(self):
        document = service.preview(self.conn, ACTOR, self.body())
        template = load_workbook(workbook.TEMPLATE)
        payload = workbook.generate(document)
        result = load_workbook(BytesIO(payload))
        sheet = result["接收登记"]
        reference = template["接收登记"]
        self.assertEqual(result.loaded_theme, template.loaded_theme)
        self.assertEqual(sheet.sheet_format.defaultRowHeight, 60)
        self.assertEqual(sheet.sheet_view.zoomScale, 40)
        self.assertEqual(sheet.sheet_view.zoomScaleNormal, 40)
        for row in (3, 4, 5):
            self.assertEqual(sheet.row_dimensions[row].height, 60)
        with ZipFile(BytesIO(payload)) as archive:
            styles = ElementTree.fromstring(archive.read("xl/styles.xml"))
        namespace = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        normal = styles.find("s:cellStyles/s:cellStyle[@name='Normal']", namespace)
        normal_style = styles.find("s:cellStyleXfs", namespace)[int(normal.get("xfId"))]
        normal_font = styles.find("s:fonts", namespace)[int(normal_style.get("fontId"))]
        self.assertEqual(normal_font.find("s:name", namespace).get("val"), "等线")
        self.assertEqual(normal_font.find("s:sz", namespace).get("val"), "11")
        self.assertEqual(sheet["B3"].font.name, "宋体")
        self.assertEqual(sheet["B3"].font.sz, 20)
        self.assertTrue(sheet["B3"].font.bold)
        self.assertFalse(sheet["B4"].font.bold)
        self.assertEqual(sheet["D3"].fill.fgColor.rgb, "FFFFF3D1")
        self.assertEqual(sheet["Q4"].font.color.rgb, "FFFF0000")
        self.assertEqual(sheet["H4"].number_format, reference["H4"].number_format)
        for column in range(2, 22):
            letter = sheet.cell(3, column).column_letter
            self.assertEqual(sheet.column_dimensions[letter].width, reference.column_dimensions[letter].width)
            self.assertIsNone(reference.cell(4, column).value)
            for attribute in ("font", "fill", "border", "alignment"):
                self.assertEqual(
                    copy.copy(getattr(sheet.cell(3, column), attribute)),
                    copy.copy(getattr(reference.cell(3, column), attribute)),
                )
                for row in (4, 5):
                    if sheet.cell(row, column).value == "待补充" and attribute in ("font", "fill"):
                        self.assertEqual(sheet.cell(row, column).fill.fgColor.rgb, "FFFFC7CE")
                        self.assertEqual(sheet.cell(row, column).font.color.rgb, "FF9C0006")
                        self.assertEqual(sheet.cell(row, column).font.name, reference.cell(4, column).font.name)
                        self.assertEqual(sheet.cell(row, column).font.sz, reference.cell(4, column).font.sz)
                        continue
                    self.assertEqual(
                        copy.copy(getattr(sheet.cell(row, column), attribute)),
                        copy.copy(getattr(reference.cell(4, column), attribute)),
                    )
        allowed_values = {*workbook.HEADERS, "实验动物接收信息"}
        self.assertTrue(
            all(cell.value in allowed_values for row in reference for cell in row if cell.value is not None)
        )
        template.close()
        result.close()

    def test_missing_cells_are_marked_without_changing_zero_spacers_or_later_rows(self):
        document = service.preview(self.conn, ACTOR, self.body())
        first, second = document["rows"]
        first.update(supplier=" ", actualReceiptDate="invalid", quantity=0, notes="", grade="")
        first["project"]["pi"] = ""
        second["quantity"] = None
        book = load_workbook(BytesIO(workbook.generate(document)))
        template = load_workbook(workbook.TEMPLATE)
        sheet = book["接收登记"]
        for address in ("C4", "H4", "Q4", "P5", "K4", "L4", "R4", "S4"):
            self.assertEqual(sheet[address].value, "待补充")
            self.assertEqual(sheet[address].fill.fgColor.rgb, "FFFFC7CE")
            self.assertEqual(sheet[address].font.color.rgb, "FF9C0006")
        self.assertEqual(sheet["P4"].value, 0)
        self.assertIsNone(sheet["M4"].value)
        self.assertIsNone(sheet["U4"].value)
        self.assertEqual(sheet["C5"].value, "申请负责人；共同负责人")
        self.assertEqual(sheet["Q5"].value, second["supplier"])
        for column in ("C", "P", "Q"):
            self.assertEqual(
                copy.copy(sheet[f"{column}5" if column != "P" else "P4"].fill),
                copy.copy(template["接收登记"][f"{column}4"].fill),
            )
        template.close()
        book.close()

    def test_http_unauthenticated_never_opens_database(self):
        handler = Mock()
        handler.current_user.return_value = None
        with patch.object(routes, "connect_db") as connect:
            self.assertEqual(routes.read(handler, {}).status, 401)
            self.assertEqual(routes.prepare(handler, {}).status, 401)
            connect.assert_not_called()

    def test_http_export_logs_once_and_does_not_change_source_batches(self):
        body = self.body()
        full = service.preview(self.conn, ACTOR, body)
        summary = service.preview(self.conn, ACTOR, body, summary=True)
        self.assertEqual(summary, {key: value for key, value in full.items() if key != "rows"})
        body["view"] = "summary"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "copy.sqlite"
            with sqlite3.connect(path, factory=ClosingConnection) as target:
                self.conn.backup(target)

            def connect():
                connection = sqlite3.connect(path, factory=ClosingConnection)
                connection.row_factory = sqlite3.Row
                return connection

            handler = Mock(path="/api/receptions/export")
            handler.current_user.return_value = ACTOR
            handler.read_json_body.return_value = body
            with patch.object(routes, "connect_db", side_effect=connect):
                handler.path = "/api/receptions/preview"
                self.assertEqual(routes.prepare(handler, {}).payload, summary)
                handler.path = "/api/receptions/export"
                self.assertTrue(routes.prepare(handler, {}))
            handler.send_download.assert_called_once()
            self.assertTrue(handler.send_download.call_args.args[0].startswith(b"PK"))
            with connect() as connection:
                audit_ids = connection.execute(
                    "SELECT id FROM audit_events WHERE action='reception.exported'"
                ).fetchall()
                self.assertEqual(len(audit_ids), 1)
                audit = json.loads(read_payload(connection, audit_ids[0]["id"]))
                self.assertEqual(audit["actorUserId"], ACTOR["id"])
                self.assertEqual(audit["after"]["rowCount"], 2)
                self.assertEqual(audit["after"]["batchIds"], body["ids"])
                self.assertEqual(
                    connection.execute("SELECT payload FROM intake_batches").fetchone()[0],
                    self.conn.execute("SELECT payload FROM intake_batches").fetchone()[0],
                )
