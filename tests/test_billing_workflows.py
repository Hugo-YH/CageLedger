import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from server_app.cache import invalidate_data_cache_prefixes
from server_app.domains.workflow import application as workflow_application
from server_app.domains.workflow.attachment_exports import workflow_attachment_sources
from server_app.legacy import (
    get_billing_workflow_detail,
    initialize_schema,
    list_billing_workflows_page,
    record_archived_reimbursement,
    update_workflow_status,
)
from server_app.repositories.billing_workflows import (
    list_billing_workflow_filter_options,
    list_billing_workflows_by_month,
)

ADMIN = {"id": "admin", "username": "admin", "displayName": "系统管理员", "role": "admin", "roomIds": []}


class BillingWorkflowListTests(unittest.TestCase):
    def setUp(self):
        invalidate_data_cache_prefixes("billing_workflows::")
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        initialize_schema(self.conn)

    def tearDown(self):
        self.conn.close()
        invalidate_data_cache_prefixes("billing_workflows::")

    def _insert_workflow(
        self,
        workflow_id,
        version_id,
        month,
        pi,
        manager,
        iacuc,
        amount,
        workflow_status,
        *,
        source_type="pi_merged_quantity_sheet",
        statement_fields=None,
        workflow_fields=None,
    ):
        workflow = {
            "id": workflow_id,
            "iacuc": iacuc,
            "iacucs": [iacuc],
            "month": month,
            "sourceType": source_type,
            "workflowStatus": workflow_status,
            "currentVersionId": version_id,
            "currentVersionNo": 1,
            "pi": pi,
            "manager": manager,
            **({"totalAmount": amount} if amount is not None else {}),
            **(workflow_fields or {}),
        }
        version = {
            "id": version_id,
            "workflowId": workflow_id,
            "versionNo": 1,
            "versionStatus": "active",
            "workflowStatus": workflow_status,
            "generatedAt": f"{month}-01T00:00:00+00:00",
            "statement": {
                "id": version_id,
                "pi": pi,
                "manager": manager,
                "iacuc": iacuc,
                "iacucs": [iacuc],
                "totalAmount": amount,
                **(statement_fields or {}),
            },
        }
        self.conn.execute(
            """INSERT INTO billing_workflows (id, business_key, iacuc, month, source_type, workflow_status, current_version_id, current_version_no, latest_event_at, payload)
               VALUES (?, ?, ?, ?, ?, ?, ?, 1, '', ?)""",
            (
                workflow_id,
                f"{month}:{pi}",
                iacuc,
                month,
                source_type,
                workflow_status,
                version_id,
                json.dumps(workflow, ensure_ascii=False),
            ),
        )
        self.conn.execute(
            """INSERT INTO billing_statement_versions (id, workflow_id, version_no, version_status, workflow_status, generated_at, voided_at, created_by, payload)
               VALUES (?, ?, 1, 'active', ?, ?, NULL, 'admin', ?)""",
            (version_id, workflow_id, workflow_status, version["generatedAt"], json.dumps(version, ensure_ascii=False)),
        )
        self.conn.commit()

    def _list(self, **overrides):
        filters = {
            "limit": 10,
            "offset": 0,
            "sortKey": "",
            "sortDir": "",
            "columnFilters": {},
            "status": "",
            "month": "",
            "sourceType": "",
            "iacuc": "",
            "pi": "",
        }
        filters.update(overrides)
        return list_billing_workflows_page(self.conn, filters)

    def test_list_sorts_and_filters(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_generated")
        self._insert_workflow("wf-2", "v-2", "2026-07", "李教授", "王登记", "Z2026002", 80, "statement_sent")
        self._insert_workflow("wf-3", "v-3", "2026-06", "王教授", "李登记", "Z2026003", 60, "statement_archived")

        by_pi_asc = self._list(sortKey="pi", sortDir="asc")
        # 默认列表不展示已生成，只展示已发起之后的阶段。
        self.assertEqual([item["id"] for item in by_pi_asc["items"]], ["wf-2", "wf-3"])

        by_manager = self._list(columnFilters={"manager": ["李登记"]})
        self.assertEqual([item["id"] for item in by_manager["items"]], ["wf-3"])

        by_status = self._list(columnFilters={"status": ["statement_sent"]})
        self.assertEqual([item["id"] for item in by_status["items"]], ["wf-2"])

        by_iacuc = self._list(columnFilters={"iacuc": ["Z2026003"]})
        self.assertEqual([item["id"] for item in by_iacuc["items"]], ["wf-3"])

    def test_list_billing_workflows_by_month_excludes_reverted(self):
        def insert(wf_id, month, pi, reverted):
            workflow = {
                "id": wf_id,
                "month": month,
                "pi": pi,
                "sourceType": "pi_merged_quantity_sheet",
                "workflowStatus": "statement_archived",
                "reimbursementForms": [{"formNo": "BX-1", "amount": 10, "fundingBookNo": "B-1"}],
                "reimbursementFormNote": "已交回",
            }
            if reverted:
                workflow["revertedAt"] = "2026-06-10T00:00:00+00:00"
            self.conn.execute(
                """INSERT INTO billing_workflows (
                       id, business_key, iacuc, month, source_type, workflow_status,
                       current_version_id, current_version_no, latest_event_at, payload
                   ) VALUES (?, ?, 'Z2026001', ?, 'pi_merged_quantity_sheet', 'statement_archived', '', 1, '', ?)""",
                (wf_id, f"{month}:{pi}:{wf_id}", month, json.dumps(workflow, ensure_ascii=False)),
            )

        insert("wf-1", "2026-06", "张教授", True)
        insert("wf-2", "2026-06", "张教授", False)
        insert("wf-3", "2026-07", "张教授", False)
        self.conn.commit()

        result = list_billing_workflows_by_month(self.conn, "2026-06")
        self.assertEqual([item["id"] for item in result], ["wf-2"])

    def test_list_filters_accept_multiple_values_per_column(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_generated")
        self._insert_workflow("wf-2", "v-2", "2026-07", "李教授", "王登记", "Z2026002", 80, "statement_sent")
        self._insert_workflow("wf-3", "v-3", "2026-06", "王教授", "李登记", "Z2026003", 60, "statement_archived")

        by_statuses = self._list(columnFilters={"status": ["statement_sent", "statement_archived"]})
        self.assertEqual(sorted(item["id"] for item in by_statuses["items"]), ["wf-2", "wf-3"])

        by_managers = self._list(columnFilters={"manager": ["李登记", "王登记"]})
        self.assertEqual(sorted(item["id"] for item in by_managers["items"]), ["wf-2", "wf-3"])

        by_months = self._list(columnFilters={"month": ["2026-07", "2026-06"]})
        self.assertEqual(len(by_months["items"]), 2)

    def test_fee_type_groups_sources_for_filters_counts_and_paged_sorting(self):
        for key, month, source, status in [
            ("legacy", "2026-07", "cage_map", "statement_locked"),
            ("quantity", "2026-07", "pi_merged_quantity_sheet", "statement_sent"),
            ("service", "2026-07", "pi_merged_technical_service", "statement_sent"),
            ("other", "2026-08", "pi_merged_technical_service", "statement_sent"),
            ("draft", "2026-07", "pi_merged_technical_service", "statement_generated"),
        ]:
            self._insert_workflow(key, f"v-{key}", month, key, "登记员", key, 100, status, source_type=source)

        filters = {"month": ["2026-07"], "feeType": ["technical_service"]}
        self.assertEqual(
            list_billing_workflow_filter_options(self.conn, {"columnFilters": filters}, "feeType"),
            [
                {"value": "feeding", "label": "饲养费", "count": 2},
                {"value": "technical_service", "label": "技术服务费", "count": 1},
            ],
        )
        self.assertEqual([item["id"] for item in self._list(columnFilters=filters)["items"]], ["service"])
        feeding = {"feeType": ["feeding"]}
        self.assertEqual(self._list(columnFilters=feeding), self._list(sourceType="feeding"))
        self.assertEqual(
            list_billing_workflow_filter_options(self.conn, {"columnFilters": feeding}, "month"),
            [{"value": "2026-07", "label": "2026-07", "count": 2}],
        )
        both = {**filters, "feeType": ["technical_service", "feeding"]}
        first = self._list(columnFilters=both, sortKey="feeType", sortDir="asc", limit=2)
        self.assertEqual(first["page"]["total"], 3)
        self.assertEqual({item["id"] for item in first["items"]}, {"legacy", "quantity"})
        reverse = self._list(columnFilters=both, sortKey="feeType", sortDir="desc", limit=1)
        self.assertEqual([item["id"] for item in reverse["items"]], ["service"])

    def test_list_default_excludes_generated(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_generated")
        self._insert_workflow("wf-2", "v-2", "2026-07", "李教授", "王登记", "Z2026002", 80, "statement_sent")
        result = self._list()
        self.assertEqual([item["id"] for item in result["items"]], ["wf-2"])
        statuses = list_billing_workflow_filter_options(self.conn, {"columnFilters": {}}, "status")
        self.assertEqual({item["value"] for item in statuses}, {"statement_sent"})

    def test_detail_includes_audit_fields(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        detail = get_billing_workflow_detail(self.conn, "wf-1")
        self.assertEqual(detail["manager"], "李登记")
        self.assertIn("sentBy", detail)
        self.assertIn("sheetUpdatedAt", detail)

    def test_filter_options_group_by_status_and_scalar(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_generated")
        self._insert_workflow("wf-2", "v-2", "2026-07", "李教授", "王登记", "Z2026002", 80, "statement_sent")

        statuses = list_billing_workflow_filter_options(self.conn, {"columnFilters": {}}, "status")
        labels = {item["value"]: item["label"] for item in statuses}
        self.assertEqual(labels["statement_sent"], "已发起")
        self.assertNotIn("statement_generated", labels)

        managers = list_billing_workflow_filter_options(self.conn, {"columnFilters": {}}, "manager")
        self.assertEqual({item["value"] for item in managers}, {"李登记", "王登记"})

    def test_filter_options_scalar_column_respects_existing_scalar_filter(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        self._insert_workflow("wf-2", "v-2", "2026-08", "李教授", "王登记", "Z2026002", 80, "statement_sent")

        # 已按月份筛选后，再取“项目负责人”列的可选项，必须只返回该月份下的值，
        # 而不是因为 WHERE 拼接错误返回空结果或抛出 SQL 语法错误。
        pis = list_billing_workflow_filter_options(self.conn, {"columnFilters": {"month": ["2026-07"]}}, "pi")
        self.assertEqual({item["value"] for item in pis}, {"张教授"})

        managers = list_billing_workflow_filter_options(self.conn, {"columnFilters": {"month": ["2026-08"]}}, "manager")
        self.assertEqual({item["value"] for item in managers}, {"王登记"})

    def test_progress_and_archive_filters_use_the_current_statement_and_independent_facets(self):
        stages = [
            ("generated", "statement_generated", {}),
            ("sent", "statement_sent", {}),
            ("registered", "statement_archived", {}),
            ("finance", "submitted_to_finance", {}),
            ("locked-explicit", "statement_locked", {"lockedFromStatus": "statement_sent"}),
            ("locked-false", "statement_locked", {"signedStatementReturned": False}),
            ("locked-missing", "statement_locked", {}),
            ("locked-zero", "statement_locked", {"signedStatementReturned": 0}),
            ("technical", "statement_locked", {"lockedFromStatus": "statement_archived"}),
        ]
        for index, (identity, status, fields) in enumerate(stages):
            self._insert_workflow(
                identity,
                f"v-{identity}",
                "2026-07",
                f"负责人 {index}",
                "登记员",
                f"Z20260{index:03}",
                100,
                status,
                source_type="pi_merged_technical_service" if identity == "technical" else "pi_merged_quantity_sheet",
                workflow_fields={"lockedFromStatus": "statement_archived", "signedStatementReturned": False},
                statement_fields=fields,
            )

        def items(**filters):
            return self._list(sourceType="feeding", **filters)["items"]

        def identities(**filters):
            return [item["id"] for item in items(**filters)]

        archived = {"archive": ["archived"]}
        sent = {**archived, "progress": ["statement_sent"]}
        registered = {**archived, "progress": ["statement_archived"]}
        self.assertEqual(set(identities(columnFilters=sent)), {"locked-explicit", "locked-false"})
        self.assertEqual(set(identities(columnFilters=registered)), {"locked-missing", "locked-zero"})
        self.assertEqual({item["workflowStatus"] for item in items(columnFilters=sent)}, {"statement_locked"})
        self.assertEqual(identities(status="statement_generated"), ["generated"])
        self.assertEqual(identities(columnFilters={"progress": ["statement_generated"]}), [])
        self.assertEqual(identities(columnFilters={"status": ["statement_sent"], **archived}), [])

        progress_order = identities(sortKey="progress", sortDir="asc")
        self.assertLess(progress_order.index("sent"), progress_order.index("registered"))
        self.assertLess(progress_order.index("registered"), progress_order.index("finance"))
        self.assertEqual(identities(sortKey="archive", sortDir="asc")[:3], ["finance", "registered", "sent"])

        filters = {"sourceType": "feeding", "columnFilters": registered}
        progress_options = list_billing_workflow_filter_options(self.conn, filters, "progress")
        self.assertCountEqual(
            progress_options,
            [
                {"value": "statement_sent", "label": "已发起", "count": 2},
                {"value": "statement_archived", "label": "已登记", "count": 2},
            ],
        )
        archive_options = list_billing_workflow_filter_options(self.conn, filters, "archive")
        self.assertCountEqual(
            archive_options,
            [
                {"value": "unarchived", "label": "未归档", "count": 1},
                {"value": "archived", "label": "已归档", "count": 2},
            ],
        )
        self.assertNotIn(
            "statement_generated",
            {item["value"] for item in list_billing_workflow_filter_options(self.conn, {}, "progress")},
        )

    def test_return_columns_distinguish_unknown_historical_flags_and_zero_amounts(self):
        cases = [
            ("sent", "statement_sent", 20, True, False, "unrecorded", "unrecorded"),
            ("current", "statement_archived", 20, True, False, "returned", "pending"),
            ("archived", "statement_locked", 20, 0, 1, "pending", "returned"),
            ("missing", "statement_archived", 20, None, None, "unrecorded", "unrecorded"),
            ("no-amount", "statement_locked", None, None, None, "unrecorded", "unrecorded"),
            ("invalid", "statement_locked", 20, "false", "1", "unrecorded", "unrecorded"),
            ("unknown", "statement_locked", 20, 2, 0, "unrecorded", "pending"),
            ("free", "statement_archived", 0, 1, False, "returned", "not_required"),
            ("free-sent", "statement_sent", 0, None, None, "unrecorded", "not_required"),
        ]
        for identity, status, amount, signed, form, _, _ in cases:
            fields = {"signedStatementReturned": signed, "reimbursementFormReturned": form}
            if identity == "missing":
                del fields["signedStatementReturned"]
            self._insert_workflow(
                identity,
                f"v-{identity}",
                "2026-07",
                identity,
                "登记员",
                "Z2026001",
                amount,
                status,
                workflow_fields=fields,
            )
        self.assertEqual(
            {
                row["id"]: (row["statementReturnStatus"], row["reimbursementReturnStatus"])
                for row in self._list()["items"]
            },
            {identity: (statement, form) for identity, *_, statement, form in cases},
        )

        for identity, *_, statement, form in cases:
            detail = get_billing_workflow_detail(self.conn, identity)
            self.assertEqual((detail["statementReturnStatus"], detail["reimbursementReturnStatus"]), (statement, form))

    def test_return_filters_sort_and_aggregate_before_pagination(self):
        for identity, status, amount, signed, form in (
            ("generated", "statement_generated", 50, False, False),
            ("sent", "statement_sent", 50, False, False),
            ("pending", "statement_archived", 50, True, False),
            ("partial", "statement_locked", 50, True, True),
            ("free", "statement_archived", 0, True, False),
            ("technical", "statement_locked", 50, False, True),
        ):
            self._insert_workflow(
                identity,
                f"v-{identity}",
                "2026-07",
                identity,
                "登记员",
                "Z2026001",
                amount,
                status,
                source_type="pi_merged_technical_service" if identity == "technical" else "pi_merged_quantity_sheet",
                workflow_fields={
                    "signedStatementReturned": signed,
                    "reimbursementFormReturned": form,
                    "receivedAmount": 10 if form else 0,
                },
            )
        signed, form = "signedStatementReturned", "reimbursementFormReturned"
        combined = {signed: ["returned"], form: ["pending", "returned"]}
        result = self._list(columnFilters=combined, sortKey=form, sortDir="asc", limit=1)
        self.assertEqual(result["page"]["total"], 2)
        self.assertEqual([item["id"] for item in result["items"]], ["pending"])
        self.assertEqual(self._list(columnFilters=combined, sortKey=form, sortDir="desc")["items"][0]["id"], "partial")
        only_returned = {form: ["returned"], "archive": ["archived"]}
        rows = self._list(columnFilters=only_returned, sortKey=signed, sortDir="asc")["items"]
        self.assertEqual([item["id"] for item in rows], ["technical", "partial"])
        iacuc_filters = {**combined, "archive": ["archived"], "progress": ["statement_archived"]}
        self.assertEqual(
            list_billing_workflow_filter_options(self.conn, {"columnFilters": iacuc_filters}, "iacuc"),
            [{"value": "Z2026001", "label": "Z2026001", "count": 1}],
        )
        self.assertCountEqual(
            list_billing_workflow_filter_options(self.conn, {"columnFilters": combined}, form),
            [
                {"value": "pending", "label": "未交回", "count": 1},
                {"value": "returned", "label": "已交回", "count": 1},
                {"value": "not_required", "label": "无需报销", "count": 1},
            ],
        )
        filters = {"sourceType": "feeding", "columnFilters": {signed: ["pending"]}}
        self.assertCountEqual(
            list_billing_workflow_filter_options(self.conn, filters, signed),
            [
                {"value": "unrecorded", "label": "未登记", "count": 1},
                {"value": "returned", "label": "已交回", "count": 3},
            ],
        )

    def test_sent_workflow_can_revert_to_generated(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        workflow, version, event = update_workflow_status(
            self.conn, "wf-1", "statement_generated", ADMIN, "撤回已发起流程"
        )
        self.assertEqual(workflow["workflowStatus"], "statement_generated")
        self.assertEqual(version["statement"]["workflowStatus"], "statement_generated")
        self.assertEqual(event["eventType"], "statement_sent_reverted")
        self.assertEqual(version["statement"]["revertedBy"]["displayName"], "系统管理员")

    def test_reverting_workflow_requires_reason(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        with self.assertRaisesRegex(ValueError, "请填写撤回原因"):
            update_workflow_status(self.conn, "wf-1", "statement_generated", ADMIN, "")

    def test_advance_to_sent_records_sent_by(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_generated")
        workflow, version, event = update_workflow_status(self.conn, "wf-1", "statement_sent", ADMIN, "发起结算流程")
        statement = version["statement"]
        self.assertEqual(workflow["workflowStatus"], "statement_sent")
        self.assertEqual(statement["sentBy"]["displayName"], "系统管理员")
        self.assertTrue(statement["sentAt"])
        self.assertEqual(event["eventType"], "statement_sent")

    def test_archived_registration_derives_received_amount_from_forms(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        workflow, version, event = update_workflow_status(
            self.conn,
            "wf-1",
            "statement_archived",
            ADMIN,
            "交回保存登记",
            {
                "signedStatementReturned": True,
                "signedStatementNote": "结算单备注",
                "reimbursementFormReturned": True,
                "reimbursementFormNote": "报销单备注",
                "reimbursementForms": [
                    {"formNo": "BX-001", "amount": 100},
                    {"formNo": "BX-002", "amount": 50},
                ],
            },
        )
        statement = version["statement"]
        self.assertEqual(statement["workflowStatus"], "statement_archived")
        self.assertEqual(statement["receivedAmount"], 150)
        self.assertEqual(statement["signedStatementNote"], "结算单备注")
        self.assertEqual(statement["reimbursementFormNote"], "报销单备注")
        self.assertEqual(event["signedStatementNote"], "结算单备注")
        self.assertEqual(event["reimbursementFormNote"], "报销单备注")
        self.assertEqual([entry["formNo"] for entry in statement["reimbursementForms"]], ["BX-001", "BX-002"])
        self.assertEqual(event["eventType"], "statement_registered_archived")

    def test_archived_registration_requires_signed_statement(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        with self.assertRaisesRegex(ValueError, "请确认已交回饲养费结算单"):
            update_workflow_status(
                self.conn,
                "wf-1",
                "statement_archived",
                ADMIN,
                "空交回登记",
                {},
            )

    def test_registration_and_recording_reject_unfilled_reimbursement_numbers(self):
        self._insert_workflow("wf-1", "v-1", "2026-12", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        entries = [{"formNo": "BXD10012026**000256", "amount": 100}]
        registration = {
            "signedStatementReturned": True,
            "reimbursementFormReturned": True,
            "reimbursementForms": entries,
        }
        with self.assertRaisesRegex(ValueError, "请替换报销单号中的"):
            update_workflow_status(self.conn, "wf-1", "statement_archived", ADMIN, "交回登记", registration)

        entries[0]["formNo"] = "BXD1001202611000256"
        _, version, _ = update_workflow_status(self.conn, "wf-1", "statement_archived", ADMIN, "交回登记", registration)
        self.assertEqual(version["statement"]["reimbursementFormNos"], ["BXD1001202611000256"])

        with self.assertRaisesRegex(ValueError, "请替换报销单号中的"):
            record_archived_reimbursement(
                self.conn, "wf-1", [{"formNo": "BXD1001202612000**9", "amount": 50}], ADMIN, "补录"
            )
        _, version, _ = record_archived_reimbursement(
            self.conn, "wf-1", [{"formNo": "BXD1001202612000129", "amount": 50}], ADMIN, "补录"
        )
        self.assertEqual(version["statement"]["reimbursementFormNos"], ["BXD1001202611000256", "BXD1001202612000129"])
        self.assertEqual(version["statement"]["receivedAmount"], 150)

    def test_registration_persists_reimbursement_funding_book_no(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        workflow, version, _ = update_workflow_status(
            self.conn,
            "wf-1",
            "statement_archived",
            ADMIN,
            "交回保存登记",
            {
                "signedStatementReturned": True,
                "reimbursementFormReturned": True,
                "reimbursementForms": [
                    {"formNo": "BX-001", "amount": 100, "fundingBookNo": "30309010012125"},
                ],
            },
        )
        self.assertEqual(
            version["statement"]["reimbursementForms"],
            [{"formNo": "BX-001", "amount": 100, "fundingBookNo": "30309010012125"}],
        )

    def test_registration_preserves_decimal_reimbursement_amount(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        workflow, version, _ = update_workflow_status(
            self.conn,
            "wf-1",
            "statement_archived",
            ADMIN,
            "交回保存登记",
            {
                "signedStatementReturned": True,
                "reimbursementFormReturned": True,
                "reimbursementForms": [
                    {"formNo": "BX-001", "amount": 500.5},
                ],
            },
        )
        self.assertEqual(
            version["statement"]["reimbursementForms"],
            [{"formNo": "BX-001", "amount": 500.5, "fundingBookNo": ""}],
        )
        self.assertEqual(version["statement"]["receivedAmount"], 500.5)

    def test_archived_workflow_can_record_missing_reimbursement(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_archived")
        workflow, version, event = record_archived_reimbursement(
            self.conn,
            "wf-1",
            [{"formNo": "BX-LATE", "amount": 120}],
            ADMIN,
            "课题组补交报销单",
        )
        statement = version["statement"]
        self.assertEqual(workflow["workflowStatus"], "statement_archived")
        self.assertEqual(statement["workflowStatus"], "statement_archived")
        self.assertTrue(statement["reimbursementFormReturned"])
        self.assertEqual([entry["formNo"] for entry in statement["reimbursementForms"]], ["BX-LATE"])
        self.assertEqual(statement["receivedAmount"], 120)
        self.assertEqual(event["eventType"], "statement_reimbursement_recorded")
        self.assertEqual(statement["reimbursementRecordedBy"]["displayName"], "系统管理员")

    def test_locked_sent_workflow_keeps_reimbursement_when_unlocked(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        update_workflow_status(self.conn, "wf-1", "statement_locked", ADMIN, "归档流程")

        workflow, version, event = record_archived_reimbursement(
            self.conn,
            "wf-1",
            [{"formNo": "BX-LOCKED", "amount": 100}],
            ADMIN,
            "归档后补录",
        )

        self.assertEqual(workflow["workflowStatus"], "statement_locked")
        self.assertTrue(workflow["reimbursementFormReturned"])
        self.assertFalse(workflow["signedStatementReturned"])
        self.assertEqual(version["statement"]["workflowStatus"], "statement_locked")
        self.assertEqual(event["fromStatus"], "statement_locked")
        self.assertEqual(event["toStatus"], "statement_locked")
        self.assertEqual(
            version["statement"]["reimbursementForms"],
            [{"formNo": "BX-LOCKED", "amount": 100, "fundingBookNo": ""}],
        )

        workflow, version, event = update_workflow_status(self.conn, "wf-1", "statement_sent", ADMIN, "解锁后继续跟踪")
        self.assertEqual(workflow["workflowStatus"], "statement_sent")
        self.assertTrue(version["statement"]["reimbursementFormReturned"])
        self.assertEqual(
            version["statement"]["reimbursementForms"],
            [{"formNo": "BX-LOCKED", "amount": 100, "fundingBookNo": ""}],
        )
        self.assertEqual(event["eventType"], "statement_unlocked")

    def test_late_reimbursement_preserves_registered_scans_and_adds_each_readable_receipt_once(self):
        workflow_id = "wf-late"
        self._insert_workflow(
            workflow_id,
            "v-late",
            "2026-07",
            "张教授",
            "李登记",
            "Z2026001",
            100,
            "statement_sent",
            source_type="pi_merged_technical_service",
            statement_fields={"sourceType": "pi_merged_technical_service"},
        )

        def upload(kind, name):
            return workflow_application.add_billing_workflow_attachment(
                self.conn, ADMIN, workflow_id, kind, name, b"%PDF " + name.encode(), "application/pdf"
            )["item"]

        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(workflow_application, "REIMBURSEMENT_ATTACHMENTS_PATH", Path(root)),
        ):
            statement = upload("settlement", "signed.pdf")
            update_workflow_status(
                self.conn, workflow_id, "statement_archived", ADMIN, registration={"signedStatementReturned": True}
            )
            # Legacy uploads were staged without changing the registered statement.
            with patch.object(workflow_application, "_sync_registered_scans"):
                upload("settlement", "unregistered.pdf")
                missing = upload("reimbursement", "missing.pdf")
                workflow_application.workflow_attachment_path(workflow_id, missing["storedName"]).unlink()
                receipt = upload("reimbursement", "late.pdf")
            for index in (1, 2):
                workflow, version, _ = record_archived_reimbursement(
                    self.conn, workflow_id, [{"formNo": f"BX-{index}", "amount": 50}], ADMIN
                )
                self.assertEqual(workflow["attachments"], version["statement"]["attachments"])
                self.assertEqual([item["id"] for item in workflow["attachments"]], [statement["id"], receipt["id"]])
            _, scans, papers = workflow_attachment_sources(self.conn, workflow_id)
            self.assertEqual([row["original_name"] for row in scans], ["signed.pdf", "late.pdf"])
            self.assertEqual(papers, [])

    def test_zero_amount_workflow_does_not_require_or_accept_reimbursement(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 0, "statement_sent")
        workflow, version, _ = update_workflow_status(
            self.conn,
            "wf-1",
            "statement_archived",
            ADMIN,
            "零金额交回登记",
            {"signedStatementReturned": True},
        )
        self.assertFalse(workflow["reimbursementRequired"])
        self.assertFalse(version["statement"]["reimbursementRequired"])
        self.assertFalse(version["statement"]["reimbursementFormReturned"])
        invalidate_data_cache_prefixes("billing_workflows::")
        listed = self._list()["items"]
        self.assertFalse(listed[0]["reimbursementRequired"])
        with self.assertRaisesRegex(ValueError, "无需交回报销单"):
            record_archived_reimbursement(
                self.conn,
                "wf-1",
                [{"formNo": "BX-ZERO", "amount": 0}],
                ADMIN,
            )

    def test_reimbursement_recording_rejects_active_workflow(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        with self.assertRaises(ValueError):
            record_archived_reimbursement(
                self.conn,
                "wf-1",
                [{"formNo": "BX-LATE", "amount": 120}],
                ADMIN,
            )

    def test_archived_workflow_can_lock_and_unlock(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_archived")
        workflow, version, event = update_workflow_status(self.conn, "wf-1", "statement_locked", ADMIN, "归档流程")
        statement = version["statement"]
        self.assertEqual(workflow["workflowStatus"], "statement_locked")
        self.assertEqual(statement["lockedBy"]["displayName"], "系统管理员")
        self.assertTrue(statement["lockedAt"])
        self.assertEqual(event["eventType"], "statement_locked")

        workflow, version, event = update_workflow_status(self.conn, "wf-1", "statement_archived", ADMIN, "解锁流程")
        statement = version["statement"]
        self.assertEqual(workflow["workflowStatus"], "statement_archived")
        self.assertEqual(statement["unlockedBy"]["displayName"], "系统管理员")
        self.assertTrue(statement["unlockedAt"])
        self.assertEqual(event["eventType"], "statement_unlocked")

    def test_sent_workflow_can_lock_and_unlock_back_to_sent(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_sent")
        workflow, version, event = update_workflow_status(self.conn, "wf-1", "statement_locked", ADMIN, "归档流程")
        statement = version["statement"]
        self.assertEqual(workflow["workflowStatus"], "statement_locked")
        self.assertEqual(statement["lockedFromStatus"], "statement_sent")
        self.assertFalse(statement.get("signedStatementReturned", False))
        self.assertEqual(event["fromStatus"], "statement_sent")

        workflow, version, event = update_workflow_status(self.conn, "wf-1", "statement_sent", ADMIN, "解锁流程")
        statement = version["statement"]
        self.assertEqual(workflow["workflowStatus"], "statement_sent")
        self.assertEqual(statement["workflowStatus"], "statement_sent")
        self.assertTrue(statement["unlockedAt"])
        self.assertEqual(event["eventType"], "statement_unlocked")

    def test_locked_workflow_is_terminal_without_unlock(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_locked")
        with self.assertRaises(ValueError):
            update_workflow_status(self.conn, "wf-1", "statement_sent", ADMIN, "撤回")
        with self.assertRaises(ValueError):
            update_workflow_status(self.conn, "wf-1", "statement_generated", ADMIN, "撤回")

    def test_filter_options_include_locked(self):
        self._insert_workflow("wf-1", "v-1", "2026-07", "张教授", "李登记", "Z2026001", 100, "statement_locked")
        statuses = list_billing_workflow_filter_options(self.conn, {"columnFilters": {}}, "status")
        labels = {item["value"]: item["label"] for item in statuses}
        self.assertEqual(labels["statement_locked"], "已归档")


if __name__ == "__main__":
    unittest.main()
