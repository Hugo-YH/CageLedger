import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query.query import Query, query_page, run_queries
from server_app.domains.assistant_query.query_evidence import (
    PlanMismatch,
    prepare_queries,
    public_results,
    query_outcome,
)
from server_app.domains.state.entity_rules import empty_state
from server_app.domains.state.persistence import write_normalized_state
from server_app.persistence.bootstrap import initialize_schema
from server_app.repositories.entities import upsert_intake_batch


class QueryEvidenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.db = sqlite3.connect(":memory:")
        cls.addClassCleanup(cls.db.close)
        cls.db.row_factory = sqlite3.Row
        with patch("server_app.persistence.bootstrap.ensure_seed_images"):
            initialize_schema(cls.db)
        cls.db.execute("UPDATE users SET id = 'evidence-admin' WHERE role = 'admin'")
        state = empty_state()
        state.update(
            rooms=[{"id": room, "name": room} for room in ("PRIVATE_ROOM", "zone-b", "zone-c")],
            placementTasks=[
                {"id": task, "targetRoomId": "PRIVATE_ROOM", "status": "pending", "animalCount": count}
                for task, count in (("one", 31459), ("two", None), ("three", 0))
            ],
        )
        write_normalized_state(cls.db, state, "2026-12-02")
        cls.db.commit()

    def answer(self, requests, question="按条件核对记录"):
        prepared = prepare_queries(question, requests)
        results = [Query(request).execute(self.db, lambda: None, {}) for request in prepared]
        return query_outcome(prepared, results)

    def test_known_subtotal_and_missing_counts_stay_local(self):
        request = {
            "dataset": "placement_tasks",
            "filters": [{"field": "roomId", "op": "eq", "value": "PRIVATE_ROOM"}],
            "groupBy": ["roomId"],
            "metrics": [{"op": "sum", "field": "animalCount", "as": "PrivateAlias"}],
        }
        answer, evidence, review = self.answer([request], "按房间核对任务登记了多少只")
        self.assertIn("31", answer)
        self.assertIn("已知小计 31459 只", answer)
        self.assertIn("1 条记录缺少动物只数", answer)
        self.assertEqual(evidence["completeness"], "partial")
        self.assertEqual(evidence["detailMode"], "collapsed")
        metadata = json.dumps(review, ensure_ascii=False)
        for private in ("31459", "PrivateAlias", "PRIVATE_ROOM", "missingValue", "reference", "targets"):
            self.assertNotIn(private, metadata)
        self.assertEqual(review["queries"][0]["missingFields"], ["动物只数"])
        self.assertEqual(len(request["metrics"]), 1)

    def test_registered_zero_missing_only_and_empty_scope_have_distinct_answers(self):
        for task, expected, status in [
            ("three", "合计 0 只", "complete"),
            ("two", "只数待核实", "partial"),
            ("unknown", "没有匹配记录", "empty"),
        ]:
            request = {
                "dataset": "placement_tasks",
                "filters": [{"field": "id", "op": "eq", "value": task}],
                "metrics": [{"op": "sum", "field": "animalCount", "as": "value"}],
            }
            with self.subTest(task=task):
                answer, evidence, _ = self.answer([request])
                self.assertIn(expected, answer)
                self.assertEqual(evidence["completeness"], status)

    def test_paging_and_multiple_sources_do_not_report_page_length_as_total(self):
        detail = {"dataset": "rooms", "select": ["name"], "limit": 1}
        count = {"dataset": "rooms", "metrics": [{"op": "count", "as": "n"}]}
        answer, evidence, review = self.answer([detail, count])
        self.assertIn("本页列出 1 条", answer)
        self.assertIn("饲养间 3 条", answer)
        self.assertEqual(evidence["completeness"], "partial")
        self.assertEqual([r["window"] for r in review["queries"]], ["page", "all"])
        answer, evidence, _ = self.answer([{**detail, "offset": 9}])
        self.assertIn("本页没有", answer)
        self.assertEqual(evidence["completeness"], "unknown")

    def test_paged_aggregates_expose_only_the_requested_metrics_on_every_page(self):
        actor = {"id": "evidence-admin", "role": "admin", "active": True}
        requests = [
            {
                "dataset": "placement_tasks",
                "groupBy": ["id"],
                "metrics": [{"op": "sum", "field": "animalCount", "as": "animals"}],
                "limit": 1,
            }
        ]
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "assistant.sqlite"
            with closing(sqlite3.connect(path)) as copy:
                self.db.backup(copy)
            prepared = prepare_queries("按任务汇总动物只数", requests)
            internal = run_queries(actor, prepared, database_path=path, page_requests=requests)
            (first,) = public_results(requests, internal)
            self.assertIn("missingValue", internal[0]["rows"][0])
            second = query_page(actor, {"token": first["page"]["token"], "offset": 1}, database_path=path)
        for page in (first, second):
            self.assertEqual(set(page["rows"][0]), {"id", "animals"})
            self.assertEqual([column["key"] for column in page["columns"]], ["id", "animals"])
        self.assertNotEqual(first["rows"][0]["id"], second["rows"][0]["id"])

    def test_missing_or_wrong_temporal_event_and_quantity_cannot_be_approved(self):
        cases = [
            (
                "汇总技术服务费",
                {
                    "dataset": "technical_service_rows",
                    "metrics": [{"op": "sum", "field": "sheet.amount", "as": "fees"}],
                },
                "measure_grain",
            ),
            (
                "有多少只动物",
                {"dataset": "placement_tasks", "metrics": [{"op": "count", "as": "animals"}]},
                "animal_unit",
            ),
            (
                "上周实收几只",
                {"dataset": "intake_batches", "metrics": [{"op": "sum", "field": "quantity", "as": "count"}]},
                "actual_receipt_source",
            ),
            ("待进驻任务清单", {"dataset": "placement_tasks", "select": ["animalCount"]}, "pending_status"),
            (
                "汇总在养结余",
                {"dataset": "quantity_rows", "metrics": [{"op": "sum", "field": "animalCount", "as": "count"}]},
                "balance_grain",
            ),
            (
                "统计动物",
                {
                    "dataset": "placement_tasks",
                    "filters": [{"field": "animalCount", "op": "notNull"}],
                    "metrics": [{"op": "sum", "field": "animalCount", "as": "count"}],
                },
                "missing_values_filtered",
            ),
        ]
        for question, request, code in cases:
            with self.subTest(question=question), self.assertRaises(PlanMismatch) as raised:
                prepare_queries(question, [request])
            self.assertEqual(raised.exception.code, code)

    def test_verified_reception_quantities_exclude_stale_rows_at_their_own_grain(self):
        for batch, version, count in [("fresh", "v1", 4), ("stale", "old", 97)]:
            upsert_intake_batch(self.db, {"id": batch, "batchNo": batch, "status": "received", "updatedAt": "v1"})
            self.db.execute(
                "INSERT INTO reception_registrations VALUES (?,?,?,?,?,?)",
                (batch, batch, "2026-12-01", version, count, json.dumps({"lines": [{"id": batch, "quantity": count}]})),
            )

        def total(dataset, field):
            return {"dataset": dataset, "metrics": [{"op": "sum", "field": field, "as": "quantity"}]}

        for dataset, raw_field in [
            ("receptions", "registeredQuantity"),
            ("reception_registrations", "quantity"),
            ("reception_registration_lines", "quantity"),
        ]:
            with self.subTest(dataset=dataset):
                question = "实际接收了多少只？"
                with self.assertRaises(PlanMismatch) as raised:
                    prepare_queries(question, [total(dataset, raw_field)])
                self.assertEqual(raised.exception.code, "confirmed_registration")
                answer, evidence, _ = self.answer([total(dataset, "verifiedQuantity")], question)
                self.assertIn("已知小计 4 只", answer)
                self.assertEqual(evidence["completeness"], "partial")
                # Historical register inspection can still read its original value.
                self.assertIn("合计 101 只", self.answer([total(dataset, raw_field)], "查看历次登记的只数")[0])
        self.db.rollback()

    def test_named_fees_require_the_money_and_scope_for_both_people(self):
        question = "李四和王五上个月的应缴饲养费分别是多少？"

        def individual(name):
            return {
                "dataset": "feeding_fee_monthly",
                "select": ["pi", "payableAmount"],
                "filters": [{"field": "pi", "op": "person", "value": name}],
            }

        first, second = (individual(name) for name in ("李四", "王五"))
        self.assertEqual(prepare_queries(question, [first, second]), [first, second])
        exact = {**first, "filters": [{"field": "pi", "op": "in", "value": ["李四", "王五"]}]}
        self.assertEqual(prepare_queries("按原始组合，" + question, [exact]), [exact])
        for plans, issue in [
            ([{**first, "select": ["pi"]}, {**second, "select": ["pi"]}], "fee_amount_field"),
            ([{**first, "filters": []}, second], "fee_person_scope"),
            ([{**first, "select": ["payableAmount"]}, second], "fee_person_group"),
            ([exact], "fee_person_overlap"),
            ([second], "fee_person_scope"),
        ]:
            with self.subTest(issue=issue), self.assertRaises(PlanMismatch) as raised:
                prepare_queries(question, plans)
            self.assertEqual(raised.exception.code, issue)

    def test_animal_total_requires_a_cross_page_sum(self):
        request = {"dataset": "intake_batches", "select": ["quantity"]}
        with self.assertRaises(PlanMismatch) as raised:
            prepare_queries("这些预约一共多少只？", [request])
        self.assertEqual(raised.exception.code, "animal_total")
        self.assertEqual(prepare_queries("分别列出这些预约多少只", [request]), [request])

    def test_count_missing_coverage_accounted_for_once_when_alias_collides(self):
        request = {
            "dataset": "placement_tasks",
            "metrics": [
                {"op": "min", "field": "animalCount", "as": "missingValue"},
                {"op": "max", "field": "animalCount", "as": "missingValue_"},
            ],
        }
        (enriched,) = prepare_queries("任务的登记只数范围", [request])
        self.assertEqual([m["op"] for m in enriched["metrics"]], ["min", "max", "countMissing"])
        answer, evidence, _ = self.answer([request])
        self.assertIn("已登记最低值 0 只", answer)
        self.assertIn("已登记最高值 31459 只", answer)
        self.assertIn("未完整登记", evidence["missing"][0])
