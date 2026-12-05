import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query.answer_shape import review_only_inverts_verified_rank, unpack_answer_shape
from server_app.domains.assistant_query.grounding import Period
from server_app.domains.assistant_query.query import Query, QueryError, query_page, run_queries
from server_app.domains.assistant_query.query_evidence import (
    PlanMismatch,
    normalize_answer_queries,
    prepare_queries,
    public_results,
    query_outcome,
    selected_record_answer,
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

    def test_aggregate_syntax_preserves_dated_bounds_and_references_to_a_localized_alias(self):
        def request(bounds):
            return {
                "queries": [
                    {
                        "dataset": "intake_receipts",
                        "metrics": [{"op": "sum", "field": "cardCount", "as": "实收笼数"}],
                        "select": [],
                        "groupBy": [],
                        "filters": [bounds],
                        "orderBy": [{"field": "实收笼数", "direction": "desc"}],
                    }
                ],
                "answerShape": {"operation": "sum", "fields": ["实收笼数"]},
            }

        exact = {"field": "receiptDate", "op": "between", "value": {"start": "2025-11-17", "end": "2025-11-20"}}
        plan, shape = unpack_answer_shape(request(exact))
        queries = normalize_answer_queries("收到几笼？", plan["queries"], expectation=shape)
        query = queries[0]
        self.assertEqual(
            query["filters"], [{"field": "receiptDate", "op": "during", "value": ["2025-11-17", "2025-11-20"]}]
        )
        alias = query["metrics"][0]["as"]
        self.assertEqual(query["orderBy"][0]["field"], alias)
        self.assertEqual(shape["fields"], [alias])
        invalid = {**exact, "value": {"start": "2025-11-17", "end": None}}
        plan, shape = unpack_answer_shape(request(invalid))
        with self.assertRaises(QueryError):
            normalize_answer_queries("收到几笼？", plan["queries"], expectation=shape)

    def test_paging_and_multiple_sources_do_not_report_page_length_as_total(self):
        detail = {"dataset": "rooms", "select": ["name"], "limit": 1}
        count = {"dataset": "rooms", "metrics": [{"op": "count", "as": "n"}]}
        answer, evidence, review = self.answer([detail, count])
        self.assertIn("本页列出 1 条", answer)
        self.assertIn("饲养间 3 条", answer)
        self.assertEqual(evidence["completeness"], "partial")
        self.assertEqual(evidence["dataCompleteness"], "complete")
        self.assertEqual(evidence["coverage"], "paged")
        self.assertEqual([r["window"] for r in review["queries"]], ["page", "all"])
        answer, evidence, _ = self.answer([{**detail, "offset": 9}])
        self.assertIn("本页没有", answer)
        self.assertEqual(evidence["completeness"], "unknown")
        self.assertEqual(evidence["dataCompleteness"], "unknown")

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

    def ask(self, question, plans, *, expectation=None, periods=(), today=None):
        public = normalize_answer_queries(question, plans, expectation=expectation, today=today)
        internal = prepare_queries(question, public)
        results = [Query(q).execute(self.db, lambda: None, {}) for q in internal]
        answer, evidence, reviewer = query_outcome(
            internal, results, question=question, expectation=expectation, periods=periods, today=today
        )
        return public, answer, evidence, reviewer

    def test_group_adapter_retains_grain_and_raw_dsl_stays_strict(self):
        q = {
            "dataset": "rooms",
            "select": ["facility"],
            "groupBy": ["facility"],
            "metrics": [{"op": "count", "as": "n"}],
        }
        with self.assertRaises(QueryError):
            Query(q)
        (normalized,), answer, _, _ = self.ask("每个设施有几间饲养间？", [q])
        self.assertNotIn("select", normalized)
        self.assertIn("珠江新城", answer)
        self.assertIn("3 条", answer)
        for select in (["id"], ["facility", "name"], ["facility", "facility"]):
            with self.subTest(select=select), self.assertRaises(QueryError):
                normalize_answer_queries("每个设施有几间饲养间？", [{**q, "select": select}])

    def test_event_count_empty_and_local_period_proof_are_separate(self):
        p = Period("指定日期", date(2026, 10, 24), date(2026, 10, 24))
        q = {
            "dataset": "intake_receipts",
            "select": ["receiptDate"],
            "filters": [{"field": "receiptDate", "op": "during", "value": ["2026-10-24", "2026-10-24"]}],
        }
        plans, answer, evidence, reviewer = self.ask("指定日期发生了几次到货？", [q], periods=(p,))
        self.assertEqual(plans[0]["metrics"][0]["op"], "count")
        self.assertIn("0 次", answer)
        self.assertTrue(reviewer["queries"][0]["answerCoverage"]["periodMatched"])
        self.assertTrue(reviewer["queries"][0]["answerCoverage"]["unitMatched"])
        self.assertNotIn("2026-10-24", json.dumps(reviewer))
        self.assertIn("2026-10-24", "".join(evidence["scopeLabels"]))
        q["filters"][0]["value"] = ["2026-10-24", "2026-10-26"]
        self.assertFalse(
            self.ask("指定日期发生了几次到货？", [q], periods=(p,))[-1]["queries"][0]["answerCoverage"]["periodMatched"]
        )
        q["filters"] = []
        self.assertNotIn("periodMatched", self.ask("到货过几次？", [q])[-1]["queries"][0]["answerCoverage"])

    def test_explicit_event_extremum_precedes_details_and_checks_all_rows(self):
        self.db.executemany(
            "UPDATE placement_tasks SET actual_move_in_date=? WHERE id=?",
            [("2026-11-14", "one"), ("2026-11-23", "two"), ("2026-12-01", "three")],
        )
        try:
            question = "实际入房最迟是哪一天？"
            q = {
                "dataset": "placement_tasks",
                "select": ["id", "actualMoveInDate"],
                "orderBy": [{"field": "actualMoveInDate", "direction": "asc"}],
                "limit": 1,
            }
            (plan,), answer, evidence, review = self.ask(question, [q])
            self.assertEqual(plan["metrics"][0]["op"], "max")
            self.assertIn("2026-12-01", answer.split("。")[0])
            self.assertTrue(review["queries"][0]["answerCoverage"]["rendered"])
            self.assertEqual(evidence["completeness"], "complete")
        finally:
            self.db.rollback()

    def test_requested_late_projection_in_first_sentence_and_no_unknown_fields(self):
        plans = [{"dataset": "placement_tasks", "select": ["id", "status", "roomId", "animalCount"]}]
        shape = {"operation": "list", "fields": ["animalCount"]}
        (q,), answer, _, review = self.ask("每个任务有多少只？", plans, expectation=shape)
        self.assertEqual(q["select"][0], "animalCount")
        self.assertIn("31459 只", answer.split("。")[0])
        raw = json.dumps(review)
        self.assertNotIn("31459", raw)
        self.assertTrue(review["queries"][0]["answerCoverage"]["rendered"])
        for bad in (
            {"operation": []},
            {"operation": "list", "fields": [1]},
            {"operation": "list", "fields": ["unknown"]},
        ):
            with self.subTest(bad=bad), self.assertRaises(PlanMismatch):
                self.ask("查看任务", plans, expectation=bad)

    def test_adapter_unpacks_model_result_shapes_without_crossing_queries(self):
        first = {"dataset": "rooms", "select": ["name"], "answerShape": {"operation": "list", "fields": ["name"]}}
        second = {
            "dataset": "placement_tasks",
            "metrics": [{"op": "count", "as": "n"}],
            "answerShape": {"operation": "count"},
        }
        original = {"queries": [first, second]}
        stripped, shape = unpack_answer_shape(original)
        self.assertIn("answerShape", original["queries"][0])
        self.assertNotIn("answerShape", stripped["queries"][1])
        _, answer, _, review = self.ask("列出房间名称和任务数", stripped["queries"], expectation=shape)
        self.assertIn("PRIVATE_ROOM", answer)
        self.assertIn("3 条", answer)
        self.assertEqual([q["answerCoverage"]["operation"] for q in review["queries"]], ["list", "count"])
        explicit = {"operation": "list"}
        self.assertEqual(unpack_answer_shape({**original, "answerShape": explicit})[1], explicit)
        with self.assertRaises(PlanMismatch):
            unpack_answer_shape({"queries": [{**first, "answerShape": {"operation": ["untrusted"]}}]})

    def test_followup_sums_a_per_event_counter_but_counts_events_at_their_own_grain(self):
        request = {"dataset": "data_quality_scans", "metrics": [{"op": "sum", "field": "findingCount", "as": "total"}]}
        self.assertEqual(normalize_answer_queries("上面各项加在一起有多少条？", [request]), [request])
        with self.assertRaises(PlanMismatch) as rejected:
            normalize_answer_queries("这些扫描合计执行过多少次？", [request])
        self.assertEqual(rejected.exception.code, "answer_count")
        record_count = {**request, "metrics": [{"op": "count", "as": "events"}]}
        self.assertEqual(normalize_answer_queries("这些扫描合计执行过多少次？", [record_count]), [record_count])

    def test_nearest_calendar_date_distinguishes_past_future_and_absolute_extremes(self):
        self.db.executemany(
            "UPDATE placement_tasks SET planned_move_in_date=? WHERE id=?",
            [("2026-12-01", "one"), ("2026-12-07", "two"), ("2026-12-28", "three")],
        )
        plan = {"dataset": "placement_tasks", "select": ["plannedMoveInDate"]}
        try:
            for question, expected in [
                ("下一次计划进驻是哪天？", "2026-12-07"),
                ("上一次计划进驻是哪天？", "2026-12-01"),
                ("计划进驻最早是哪天？", "2026-12-01"),
                ("计划进驻最晚是哪天？", "2026-12-28"),
            ]:
                with self.subTest(question=question):
                    _, answer, _, meta = self.ask(question, [plan], today=date(2026, 12, 3))
                    self.assertIn(expected, answer)
                    if "一次" in question:
                        self.assertTrue(meta["queries"][0]["answerCoverage"]["periodMatched"])
            # No future date may be manufactured from an expired record.
            self.assertIn("没有匹配记录", self.ask("下一次计划进驻是哪天？", [plan], today=date(2027, 1, 1))[1])
        finally:
            self.db.rollback()

    def test_count_operand_and_filter_date_are_not_requested_detail_columns(self):
        count = {
            "dataset": "placement_tasks",
            "metrics": [{"op": "count", "as": "total"}],
            "filters": [{"field": "plannedMoveInDate", "op": "eq", "value": "2026-12-03"}],
        }
        for shape in (
            {"operation": "count", "fields": ["id"]},
            {"operation": "count", "fields": ["plannedMoveInDate"]},
        ):
            with self.subTest(shape=shape):
                _, answer, _, review = self.ask("只看12月3号呢？", [count], expectation=shape)
                self.assertIn("0 条", answer)
                self.assertTrue(review["queries"][0]["answerCoverage"]["rendered"])
        with self.assertRaises(PlanMismatch):
            self.ask("还要列出每条的编号", [count], expectation={"operation": "count", "fields": ["id"]})

    def test_date_noun_for_refining_an_aggregate_is_only_a_filter(self):
        q = {
            "dataset": "placement_tasks",
            "metrics": [{"op": "sum", "field": "animalCount", "as": "animals"}],
            "filters": [{"field": "actualMoveInDate", "op": "eq", "value": "2026-12-18"}],
        }
        for shape in (
            {"operation": "sum", "fields": ["animalCount"]},
            {"operation": "sum", "fields": ["actualMoveInDate", "animalCount"]},
        ):
            _, answer, _, reviewed = self.ask(
                "把实际入房日期改成这一天，动物登记数量继续加总。", [q], expectation=shape
            )
            self.assertIn("没有匹配记录", answer)
            self.assertEqual(reviewed["queries"][0]["answerCoverage"]["fields"], ["animalCount"])
        with self.assertRaises(PlanMismatch):
            self.ask(
                "请给出日期，同时汇总动物只数。",
                [q],
                expectation={"operation": "sum", "fields": ["actualMoveInDate", "animalCount"]},
            )

    def test_closest_deadline_recognizes_scheduled_scope_and_preserves_every_filter(self):
        question = "在待进驻的任务里，离现在最近、需要提前准备的计划入房日期是哪个日期？"
        today = date(2026, 12, 3)
        scope = {"field": "status", "op": "eq", "value": "pending"}
        q = {
            "dataset": "placement_tasks",
            "filters": [scope],
            "metrics": [{"op": "max", "field": "plannedMoveInDate", "as": "d"}],
        }
        self.db.executemany(
            "UPDATE placement_tasks SET planned_move_in_date=? WHERE id=?",
            [("2026-11-29", "one"), ("2026-12-07", "two"), ("2026-12-24", "three")],
        )
        try:
            queries, answer, _, reviewed = self.ask(question, [q], today=today)
            self.assertIn("2026-12-07", answer)
            self.assertEqual(queries[0]["metrics"][0]["op"], "min")
            self.assertTrue(reviewed["queries"][0]["answerCoverage"]["periodMatched"])
            self.assertTrue(review_only_inverts_verified_rank(question, queries, {"queries": [q]}, today=today))
            for changed in (
                {**q, "filters": []},
                {**q, "filters": [{**scope, "value": "active"}]},
                {**q, "groupBy": ["roomId"]},
                {**q, "metrics": [{"op": "max", "field": "actualMoveInDate", "as": "d"}]},
            ):
                self.assertFalse(
                    review_only_inverts_verified_rank(question, queries, {"queries": [changed]}, today=today)
                )
            wrong_window = {
                **queries[0],
                "filters": [*queries[0]["filters"], {"field": "plannedMoveInDate", "op": "lte", "value": "2026-12-03"}],
            }
            self.assertFalse(review_only_inverts_verified_rank(question, [wrong_window], {"queries": [q]}, today=today))
        finally:
            self.db.rollback()
        with self.assertRaises(PlanMismatch) as issue:
            normalize_answer_queries(
                "这个日期范围中，离今天最近的是哪天？",
                [{"dataset": "placement_tasks", "select": ["actualMoveInDate"]}],
                today=today,
            )
        self.assertEqual(issue.exception.code, "date_direction")

    def test_requested_money_component_precedes_total_and_record_identifier(self):
        self.db.execute(
            "INSERT INTO reimbursement_claims(id, document_number, funding_owner, total_amount, allocated_amount, unallocated_amount, total_amount_cents, allocated_amount_cents, unallocated_amount_cents,created_by,created_by_name,created_at,updated_at,payload) "
            "VALUES ('claim-x','F-37','合成经办',89.00,51.25,37.75,8900,5125,3775,'u','测试','','','{}')"
        )
        q = {
            "dataset": "legacy_reimbursement_claims",
            "select": ["id", "documentNumber", "owner", "amount", "allocated", "unallocated"],
        }
        try:
            for declared in (None, {"operation": "list", "fields": ["amount", "documentNumber"]}):
                plans, answer, _, review = self.ask(
                    "这张报销单还有多少金额可以分配？只要未分配的部分。", [q], expectation=declared
                )
                self.assertEqual(plans[0]["select"][0], "unallocated")
                self.assertIn("未分配金额为¥37.75", answer.split("。")[0])
                self.assertNotIn("¥89.00", answer)
                self.assertNotIn("37.75", json.dumps(review))
            _, answer, _, _ = self.ask("这笔的金额具体是多少？", [q])
            for fragment in ("报销单金额为¥89.00", "已分配金额为¥51.25", "未分配金额为¥37.75"):
                self.assertIn(fragment, answer)
            with self.assertRaises(PlanMismatch):
                normalize_answer_queries(
                    "这项收费按外部价格应该是多少钱？", [{"dataset": "technical_service_sheets", "select": ["amount"]}]
                )
            selected = {"answer": "所选结果页第 1 条记录", "results": [Query(q).execute(self.db, lambda: None, {})]}
            rendered = selected_record_answer("这笔还有多少未分配金额？", selected)
            self.assertIn("未分配金额为¥37.75", rendered["answer"])
            self.assertNotIn("¥89.00", rendered["answer"])
            narrow = {**q, "select": ["documentNumber", "amount"]}
            missing = selected_record_answer(
                "这笔还有多少未分配金额？", {"results": [Query(narrow).execute(self.db, lambda: None, {})]}
            )
            self.assertIn("未分配金额", missing["answer"])
            self.assertEqual(missing["evidence"]["completeness"], "unknown")
            self.assertNotIn("¥89.00", missing["answer"])
        finally:
            self.db.rollback()

    def test_local_metric_output_names_describe_answers_without_leaking_to_review(self):
        for m, op in (
            ({"op": "sum", "field": "animalCount", "as": "RoomSubtotal"}, "sum"),
            ({"op": "count", "as": "TaskN"}, "count"),
        ):
            name = m["as"]
            q = {
                "dataset": "placement_tasks",
                "groupBy": ["room.name"],
                "metrics": [m],
                "orderBy": [{"field": name, "direction": "desc"}],
            }
            shape = {"operation": op, "fields": ["room.name", name], "groupBy": ["room.name"]}
            _, answer, _, review = self.ask("按场地核对汇总", [q], expectation=shape)
            self.assertIn("PRIVATE_ROOM", answer)
            self.assertIn("31459" if op == "sum" else "3 条", answer)
            self.assertEqual(
                review["queries"][0]["answerCoverage"]["metricTargets"], [{k: v for k, v in m.items() if k != "as"}]
            )
            self.assertNotIn(name, json.dumps(review, ensure_ascii=False))
        for q, goal in [
            (
                {"dataset": "rooms", "metrics": [{"op": "count", "as": "rowN"}]},
                {"operation": "count", "fields": ["forgedN"]},
            ),
            (
                {"dataset": "rooms", "metrics": [{"op": "count", "as": "name"}]},
                {"operation": "count", "fields": ["name"]},
            ),
            (
                {"dataset": "rooms", "metrics": [{"op": "count", "as": "rowN"}]},
                {"operation": "sum", "fields": ["rowN"]},
            ),
            (
                {"dataset": "rooms", "metrics": [{"op": "count", "as": "rowN"}]},
                {"operation": "compare", "groupBy": ["rowN"]},
            ),
            (
                {"dataset": "rooms", "metrics": [{"op": "count", "as": "rowN"}], "orderBy": [{"field": "madeUp"}]},
                {"operation": "count", "fields": ["rowN"]},
            ),
        ]:
            with self.subTest(q=q, goal=goal), self.assertRaises(QueryError):
                normalize_answer_queries("按场地核对汇总", [q], expectation=goal)

    def test_two_queries_can_use_the_same_alias_only_with_their_own_declared_goals(self):
        by_rooms = {
            "dataset": "rooms",
            "metrics": [{"op": "count", "as": "value"}],
            "answerShape": {"operation": "count", "fields": ["value"]},
        }
        by_animals = {
            "dataset": "placement_tasks",
            "metrics": [{"op": "sum", "field": "animalCount", "as": "value"}],
            "answerShape": {"operation": "sum", "fields": ["value"]},
        }
        clean, shape = unpack_answer_shape({"queries": [by_rooms, by_animals]})
        _, answer, _, review = self.ask("请分别提供两项统计", clean["queries"], expectation=shape)
        self.assertIn("31459", answer)
        self.assertEqual(
            [r["answerCoverage"]["metricTargets"] for r in review["queries"]],
            [[{"op": "count"}], [{"op": "sum", "field": "animalCount"}]],
        )
        with self.assertRaises(PlanMismatch):
            normalize_answer_queries(
                "两项统计", clean["queries"], expectation={"operation": "compare", "fields": ["value"]}
            )
        foreign = {**by_animals, "metrics": [{"op": "sum", "field": "animalCount", "as": "own"}]}
        clean, shape = unpack_answer_shape({"queries": [by_rooms, foreign]})
        with self.assertRaises(PlanMismatch):
            normalize_answer_queries("两项统计", clean["queries"], expectation=shape)
