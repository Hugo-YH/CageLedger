import hashlib
import io
import json
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import urlencode

from PIL import Image
from pypdf import PdfReader

from server_app.composition import (
    generate_billing_statement,
    generate_billing_statement_by_pi,
    generate_quantity_sheet_statement,
)
from server_app.domains.billing.document_revision import settlement_document_revision
from server_app.domains.billing.frozen import frozen_statement, frozen_statement_headers, frozen_statements
from server_app.domains.iacuc.sync import sync_project_derived_fields_after_iacuc_upload
from server_app.domains.quantity.paper_attachments import write_paper_zip
from server_app.domains.workflow import application as workflow_application
from server_app.domains.workflow.application import update_workflow_status
from server_app.domains.workflow.attachment_exports import workflow_attachment_sources, write_workflow_attachment_zip
from server_app.domains.workflow.facade import get_billing_workflow_detail, list_billing_workflow_lines
from server_app.legacy import initialize_schema
from server_app.pdf.cache import PDF_PRIORITY_WARM, PdfExportCache
from server_app.repositories.quantity_paper_attachments import save_paper_attachment
from server_app.shared.concurrency import StaleWriteError
from server_app.web.paper_attachment_exports import enqueue_settlement_paper_zip
from server_app.web.pdf_exports import (
    _enqueue_billing_pdf,
    _frozen_pdf_cache_key,
    _render_billing_summary_pdf,
    _start_billing_export,
    billing_pdf_cache_key,
    download_billing_statement_pdf,
    export_billing_statement_pdfs,
    start_pdf_export,
)
from server_app.web.read_quantity_actions import ReadQuantityActionsMixin

ADMIN = {"id": "admin", "username": "admin", "displayName": "系统管理员", "role": "admin", "roomIds": []}
IACUC = "Z2026999"


def application(*, pi="王力", facility="珠江新城"):
    return {
        "iacuc": IACUC,
        "project": "主档项目",
        "pi": pi,
        "owner": "主档实验负责人",
        "funding": "主档项目来源",
        "species": "mouse",
        "facility": facility,
    }


class BillingWorkflowFreezeTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        initialize_schema(self.conn)

    def tearDown(self):
        self.conn.close()

    def test_deleting_a_registered_scan_preserves_original_quantity_paper_in_the_workflow_zip(self):
        self.insert_sheet("source", month="2026-11")
        self.insert_workflow("scan-zip", "statement_sent", month="2026-11", source_ids=["source"])
        stored_name = f"{'a' * 32}.pdf"
        save_paper_attachment(self.conn, "source", stored_name, "2026-11-30", ADMIN["id"])
        self.conn.commit()
        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(workflow_application, "REIMBURSEMENT_ATTACHMENTS_PATH", Path(root)),
            patch("server_app.domains.quantity.paper_attachments.PAPER_ATTACHMENT_ROOT", Path(root)),
        ):
            paper = Path(root) / stored_name
            paper.write_bytes(b"%PDF original paper")
            item = workflow_application.add_billing_workflow_attachment(
                self.conn, ADMIN, "scan-zip", "settlement", "statement.pdf", b"%PDF statement", "application/pdf"
            )["item"]
            update_workflow_status(
                self.conn, "scan-zip", "statement_archived", ADMIN, registration={"signedStatementReturned": True}
            )
            self.conn.commit()
            workflow_application.delete_billing_workflow_attachment(self.conn, ADMIN, "scan-zip", item["id"])
            _, scans, papers = workflow_attachment_sources(self.conn, "scan-zip")
            self.assertEqual(scans, [])
            self.assertEqual([row["id"] for row in papers], ["source"])
            output = io.BytesIO()
            write_workflow_attachment_zip(output, "scan-zip", scans, papers)
            with zipfile.ZipFile(output) as archive:
                self.assertEqual(len(archive.namelist()), 1)
                self.assertEqual(archive.read(archive.namelist()[0]), b"%PDF original paper")
            self.assertEqual(paper.read_bytes(), b"%PDF original paper")

    def test_scan_upload_describes_the_stored_pdf_bytes(self):
        self.insert_workflow("scan-workflow", "statement_sent", month="2026-11")
        photo = io.BytesIO()
        with Image.new("RGBA", (30, 50), (50, 90, 110, 128)) as image:
            image.save(photo, "PNG")
        stem = "王力课题组-日常报销单-2026年11月-123.45元"
        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(workflow_application, "REIMBURSEMENT_ATTACHMENTS_PATH", Path(root)),
        ):
            item = workflow_application.add_billing_workflow_attachment(
                self.conn, ADMIN, "scan-workflow", "reimbursement", f"{stem}.PNG", photo.getvalue(), "image/png"
            )["item"]
            downloaded, body = workflow_application.get_billing_workflow_attachment(self.conn, ADMIN, item["id"])
            stored = Path(root) / "workflows" / "scan-workflow" / item["storedName"]
            self.assertEqual(stored.suffix, ".pdf")
            self.assertEqual(stored.read_bytes(), body)
            self.assertEqual(downloaded["originalName"], f"{stem}.pdf")
            self.assertEqual(downloaded["mimeType"], "application/pdf")
            self.assertEqual(downloaded["sizeBytes"], len(body))
            self.assertEqual(item["sha256"], hashlib.sha256(body).hexdigest())
            self.assertEqual(len(PdfReader(io.BytesIO(body)).pages), 1)

    def test_scan_decode_and_audit_failures_publish_no_attachment(self):
        self.insert_workflow("scan-workflow", "statement_sent", month="2026-11")
        self.conn.commit()
        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(workflow_application, "REIMBURSEMENT_ATTACHMENTS_PATH", Path(root)),
        ):
            with self.assertRaisesRegex(ValueError, "照片无法读取"):
                workflow_application.add_billing_workflow_attachment(
                    self.conn, ADMIN, "scan-workflow", "settlement", "扫描件.jpg", b"invalid JPEG", "image/jpeg"
                )
            photo = io.BytesIO()
            with Image.new("RGB", (20, 20), "white") as image:
                image.save(photo, "JPEG")
            with (
                patch.object(workflow_application, "write_audit_events", side_effect=RuntimeError("audit failed")),
                self.assertRaisesRegex(RuntimeError, "audit failed"),
            ):
                workflow_application.add_billing_workflow_attachment(
                    self.conn, ADMIN, "scan-workflow", "settlement", "扫描件.jpg", photo.getvalue(), "image/jpeg"
                )
            self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM billing_workflow_attachments").fetchone()[0], 0)
            self.assertEqual(list(Path(root).rglob("*.pdf")), [])

    def test_housing_registration_accepts_no_scans_or_existing_scans_and_ignores_client_metadata(self):
        workflow_id = "optional-scans"
        self.insert_workflow(workflow_id, "statement_sent", month="2026-11")
        self.conn.commit()
        registration = {
            "requireReturnAttachments": True,
            "signedStatementReturned": True,
            "reimbursementFormReturned": True,
            "reimbursementForms": [{"formNo": "BX-001", "amount": 123.45}],
            "attachments": [{"kind": "settlement"}, {"kind": "reimbursement"}],
        }

        def register(values):
            with self.conn:
                return update_workflow_status(self.conn, workflow_id, "statement_archived", ADMIN, registration=values)

        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(workflow_application, "REIMBURSEMENT_ATTACHMENTS_PATH", Path(root)),
        ):
            with self.assertRaisesRegex(ValueError, "请确认已交回"):
                register({**registration, "signedStatementReturned": False})
            with self.assertRaisesRegex(ValueError, "必须填写报销单号和金额"):
                register({**registration, "reimbursementForms": []})
            workflow, _, _ = register(registration)
            self.assertEqual(workflow["attachments"], [])
            self.assertEqual(workflow["receivedAmount"], 123.45)
            self.assertEqual(
                get_billing_workflow_detail(self.conn, workflow_id)["workflowStatus"], "statement_archived"
            )
            with self.conn:
                update_workflow_status(self.conn, workflow_id, "statement_sent", ADMIN, "重新登记")
            settlement = workflow_application.add_billing_workflow_attachment(
                self.conn, ADMIN, workflow_id, "settlement", "结算单.pdf", b"%PDF settlement", "application/pdf"
            )["item"]
            workflow, _, _ = register(registration)
            self.assertEqual([item["id"] for item in workflow["attachments"]], [settlement["id"]])
            with self.conn:
                update_workflow_status(self.conn, workflow_id, "statement_sent", ADMIN, "登记报销附件")

            reimbursement = workflow_application.add_billing_workflow_attachment(
                self.conn, ADMIN, workflow_id, "reimbursement", "报销单.pdf", b"%PDF reimbursement", "application/pdf"
            )["item"]
            workflow, _, _ = register(registration)
            self.assertEqual({item["id"] for item in workflow["attachments"]}, {settlement["id"], reimbursement["id"]})

            with self.conn:
                update_workflow_status(self.conn, workflow_id, "statement_sent", ADMIN, "核对历史扫描件")
            workflow_application.workflow_attachment_path(workflow_id, settlement["storedName"]).unlink()
            workflow, _, _ = register({**registration, "requireReturnAttachments": False})
            self.assertEqual([item["id"] for item in workflow["attachments"]], [reimbursement["id"]])

    def test_technical_service_still_requires_its_statement_but_not_the_reimbursement_scan(self):
        workflow_id = "technical-scans"
        self.insert_workflow(workflow_id, "statement_sent", month="2026-11", source_type="pi_merged_technical_service")
        self.conn.commit()
        registration = {
            "requireReturnAttachments": True,
            "signedStatementReturned": True,
            "reimbursementFormReturned": True,
            "reimbursementForms": [{"formNo": "BX-002", "amount": 123.45}],
        }
        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(workflow_application, "REIMBURSEMENT_ATTACHMENTS_PATH", Path(root)),
        ):
            with self.assertRaisesRegex(ValueError, "请上传技术服务费结算单扫描件"), self.conn:
                update_workflow_status(self.conn, workflow_id, "statement_archived", ADMIN, registration=registration)
            workflow_application.add_billing_workflow_attachment(
                self.conn, ADMIN, workflow_id, "settlement", "结算单.pdf", b"%PDF settlement", "application/pdf"
            )
            with self.conn:
                workflow, _, _ = update_workflow_status(
                    self.conn, workflow_id, "statement_archived", ADMIN, registration=registration
                )
            self.assertEqual([item["kind"] for item in workflow["attachments"]], ["settlement"])

    def insert_sheet(self, sheet_id, *, month, pi="王力", iacuc=IACUC, updated_at="2026-09-01T00:00:00+00:00"):
        payload = {
            "id": sheet_id,
            "month": month,
            "iacuc": iacuc,
            "roomId": "room-1",
            "roomName": "测试房间",
            "manager": "登记员",
            "project": "本地项目",
            "pi": pi,
            "owner": "本地负责人",
            "funding": "本地项目来源",
            "species": "rat",
            "facility": "珠江新城",
            "initialCageCount": 1,
            "initialAnimalCount": 2,
            "billingUnit": "cage_day",
            "rows": [],
            "updatedAt": updated_at,
        }
        self.conn.execute(
            """
            INSERT INTO quantity_sheets (
                id, month, iacuc, room_id, room_name, manager, project, pi, owner, funding, updated_at, payload
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                sheet_id,
                month,
                iacuc,
                payload["roomId"],
                payload["roomName"],
                payload["manager"],
                payload["project"],
                payload["pi"],
                payload["owner"],
                payload["funding"],
                updated_at,
                json.dumps(payload, ensure_ascii=False),
            ),
        )
        return payload

    def insert_workflow(
        self,
        workflow_id,
        status,
        *,
        month,
        pi="王力",
        iacuc=IACUC,
        source_type="pi_merged_quantity_sheet",
        source_ids=None,
        source_id="",
        amount=123.45,
    ):
        version_id = f"version-{workflow_id}"
        scope_iacuc = f"pi::{pi}" if source_type.startswith("pi_merged_") else iacuc
        statement = {
            "id": version_id,
            "workflowId": workflow_id,
            "versionId": version_id,
            "versionNo": 1,
            "versionStatus": "active",
            "workflowStatus": status,
            "iacuc": scope_iacuc,
            "iacucs": [iacuc],
            "month": month,
            "pi": pi,
            "project": "存档项目",
            "owner": "存档负责人",
            "funding": "存档来源",
            "sourceType": source_type,
            "totalAmount": amount,
            "totalCageDays": 9,
            "sheetUpdatedAt": "2026-09-02T00:00:00+00:00",
            "generatedAt": "2026-09-02T00:00:00+00:00",
        }
        if source_ids is not None:
            statement["sourceIds"] = source_ids
        if source_id:
            statement["sourceId"] = source_id
        version = {
            "id": version_id,
            "workflowId": workflow_id,
            "versionNo": 1,
            "versionStatus": "active",
            "workflowStatus": status,
            "generatedAt": "2026-09-02T00:00:00+00:00",
            "statement": statement,
        }
        workflow = {
            "id": workflow_id,
            "businessKey": f"pi|{scope_iacuc}|{month}|{source_type}|{workflow_id}",
            "iacuc": scope_iacuc,
            "iacucs": [iacuc],
            "month": month,
            "pi": pi,
            "sourceType": source_type,
            "workflowStatus": status,
            "currentVersionId": version_id,
            "currentVersionNo": 1,
            "currentVersion": version,
            "latestEventAt": "2026-09-02T00:00:00+00:00",
        }
        self.conn.execute(
            """
            INSERT INTO billing_workflows (
                id, business_key, iacuc, month, source_type, workflow_status,
                current_version_id, current_version_no, latest_event_at, payload
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                workflow_id,
                workflow["businessKey"],
                workflow["iacuc"],
                month,
                workflow["sourceType"],
                status,
                version_id,
                1,
                workflow["latestEventAt"],
                json.dumps(workflow, ensure_ascii=False),
            ),
        )
        self.conn.execute(
            """
            INSERT INTO billing_statement_versions (
                id, workflow_id, version_no, version_status, workflow_status,
                generated_at, voided_at, created_by, payload
            ) VALUES (?, ?, 1, 'active', ?, ?, NULL, 'admin', ?)
            """,
            (version_id, workflow_id, status, version["generatedAt"], json.dumps(version, ensure_ascii=False)),
        )
        lines = [
            {
                "id": f"line-{workflow_id}",
                "statementId": version_id,
                "date": f"{month}-01",
                "cageCount": 9,
                "amount": amount,
                "cumulative": amount,
                "iacucBreakdown": [{"iacuc": IACUC, "project": "存档项目", "cageCount": 9}],
            }
        ]
        for line in lines:
            self.conn.execute(
                "INSERT INTO billing_statement_version_lines (id, version_id, line_date, payload) VALUES (?, ?, ?, ?)",
                (line["id"], version_id, line["date"], json.dumps(line, ensure_ascii=False)),
            )
        return statement, lines

    def sheet_row(self, sheet_id):
        row = self.conn.execute(
            "SELECT project, pi, owner, funding, updated_at, payload FROM quantity_sheets WHERE id = ?", (sheet_id,)
        ).fetchone()
        return {**dict(row), "payload": json.loads(row["payload"])}

    def test_frozen_reads_reject_conflicting_identities_without_mixing_bills(self):
        month, source = "2026-08", "pi_merged_quantity_sheet"
        key_a, key_b = (month, "负责人甲"), (month, "负责人乙")
        statement_a, lines_a = self.insert_workflow("one", "statement_sent", month=month, pi=key_a[1])
        statement_b, lines_b = self.insert_workflow("two", "statement_sent", month=month, pi=key_b[1])
        self.assertNotEqual(lines_a, lines_b)
        self.assertEqual(frozen_statement(self.conn, *key_a, source), (statement_a, lines_a))
        original = self.conn.execute(
            "SELECT payload FROM billing_statement_versions WHERE id='version-one'"
        ).fetchone()[0]

        for field, identity in (
            ("$.id", "version-two"),
            ("$.workflowId", "two"),
            ("$.statement.workflowId", "two"),
            ("$.statement.id", "version-two"),
            ("$.statement.versionId", "version-two"),
        ):
            with self.subTest(field=field):
                self.conn.execute(
                    "UPDATE billing_statement_versions SET payload=json_set(?, ?, ?) WHERE id='version-one'",
                    (original, field, identity),
                )
                with self.assertRaisesRegex(ValueError, "存档身份不一致"):
                    frozen_statement(self.conn, *key_a, source)
                batch = frozen_statements(self.conn, [key_a, key_b], source)
                self.assertIsInstance(batch[key_a], ValueError)
                self.assertEqual(batch[key_b], (statement_b, lines_b))
                headers = frozen_statement_headers(self.conn, [key_a, key_b], source)
                self.assertIsInstance(headers[key_a], ValueError)
                self.assertEqual(headers[key_b], statement_b)

        self.conn.execute(
            """UPDATE billing_statement_versions SET payload=json_remove(?, '$.workflowId',
                   '$.statement.workflowId', '$.statement.id', '$.statement.versionId') WHERE id='version-one'""",
            (original,),
        )
        stored_legacy = self.conn.execute(
            "SELECT payload FROM billing_statement_versions WHERE id='version-one'"
        ).fetchone()[0]
        legacy_statement, legacy_lines = frozen_statement(self.conn, *key_a, source)
        self.assertEqual(legacy_lines, lines_a)
        self.assertEqual(legacy_statement, statement_a)
        self.assertEqual(
            self.conn.execute("SELECT payload FROM billing_statement_versions WHERE id='version-one'").fetchone()[0],
            stored_legacy,
        )

    def test_workflow_lines_use_version_membership_in_the_database(self):
        self.insert_workflow("one", "statement_sent", month="2026-08")
        self.insert_workflow("two", "statement_archived", month="2026-07")
        self.assertEqual(list_billing_workflow_lines(self.conn, "one")["versionId"], "version-one")
        with self.assertRaisesRegex(LookupError, "没有此版本"):
            list_billing_workflow_lines(self.conn, "one", "version-two")
        self.conn.execute("UPDATE billing_statement_versions SET version_status='voided' WHERE id='version-two'")
        self.assertEqual(list_billing_workflow_lines(self.conn, "two", "version-two")["versionId"], "version-two")
        self.conn.execute("UPDATE billing_workflows SET current_version_id='version-two' WHERE id='one'")
        with self.assertRaisesRegex(LookupError, "没有此版本"):
            list_billing_workflow_lines(self.conn, "one")
        self.assertEqual(get_billing_workflow_detail(self.conn, "one")["currentVersion"], {})

    def test_workflow_transition_cannot_overwrite_another_workflows_version(self):
        self.insert_workflow("one", "statement_sent", month="2026-08")
        self.insert_workflow("two", "statement_sent", month="2026-07")
        self.conn.execute("""UPDATE billing_workflows SET current_version_id='version-two',
            payload=json_set(payload,'$.currentVersionId','version-two','$.currentVersion.id','version-two') WHERE id='one'""")
        before = list(self.conn.iterdump())
        with self.assertRaisesRegex(LookupError, "有效结算单不存在"):
            update_workflow_status(self.conn, "one", "statement_locked", ADMIN)
        self.assertEqual(list(self.conn.iterdump()), before)

    def test_workflow_transition_cannot_overwrite_its_own_historical_version(self):
        self.insert_workflow("one", "statement_sent", month="2026-08")
        self.conn.execute("""INSERT INTO billing_statement_versions
            (id,workflow_id,version_no,version_status,workflow_status,generated_at,payload)
            SELECT 'old-version',workflow_id,0,'voided',workflow_status,generated_at,
                json_set(payload,'$.id','old-version','$.statement.id','old-version','$.statement.versionId','old-version')
            FROM billing_statement_versions WHERE id='version-one'""")
        self.conn.execute("""UPDATE billing_workflows SET
            payload=json_set(payload,'$.currentVersionId','old-version','$.currentVersion.id','old-version')
            WHERE id='one'""")
        before = list(self.conn.iterdump())
        with self.assertRaisesRegex(ValueError, "当前版本指针不一致"):
            update_workflow_status(self.conn, "one", "statement_locked", ADMIN)
        self.assertEqual(list(self.conn.iterdump()), before)

    def test_frozen_feeding_amount_or_quantity_cannot_hide_missing_daily_lines(self):
        month, source = "2026-08", "pi_merged_quantity_sheet"
        key = (month, "负责人甲")
        statement, _ = self.insert_workflow("one", "statement_sent", month=month, pi=key[1])
        self.conn.execute("DELETE FROM billing_statement_version_lines WHERE version_id='version-one'")
        original = self.conn.execute(
            "SELECT payload FROM billing_statement_versions WHERE id='version-one'"
        ).fetchone()[0]
        zero = self.conn.execute(
            "SELECT json_set(?, '$.statement.totalAmount', 0, '$.statement.totalCageDays', 0)", (original,)
        ).fetchone()[0]
        for field, value in (("totalAmount", "12.20"), ("totalCageDays", 1), ("totalAnimalDays", 2)):
            with self.subTest(field=field):
                self.conn.execute(
                    "UPDATE billing_statement_versions SET payload=json_set(?, ?, ?) WHERE id='version-one'",
                    (zero, f"$.statement.{field}", value),
                )
                with self.assertRaisesRegex(ValueError, "缺少逐日明细"):
                    frozen_statement(self.conn, *key, source)
                with self.assertRaisesRegex(ValueError, "缺少逐日明细"):
                    list_billing_workflow_lines(self.conn, "one")
                self.assertIsInstance(frozen_statements(self.conn, [key], source)[key], ValueError)
                self.assertIsInstance(frozen_statement_headers(self.conn, [key], source)[key], ValueError)
        self.conn.execute("UPDATE billing_statement_versions SET payload=? WHERE id='version-one'", (zero,))
        empty_statement = {**statement, "totalAmount": 0, "totalCageDays": 0}
        self.assertEqual(frozen_statement(self.conn, *key, source), (empty_statement, []))
        self.assertEqual(frozen_statements(self.conn, [key], source)[key], (empty_statement, []))
        self.assertEqual(frozen_statement_headers(self.conn, [key], source)[key], empty_statement)

    def test_iacuc_sync_freezes_issued_sources_but_updates_generated_and_unlisted_sheets(self):
        protected = {
            "sheet-sent": "statement_sent",
            "sheet-archived": "statement_archived",
            "sheet-locked": "statement_locked",
        }
        before = {}
        for sheet_id, status in protected.items():
            self.insert_sheet(sheet_id, month="2026-08")
            self.insert_workflow(
                f"workflow-{sheet_id}",
                status,
                month="2026-08",
                source_ids=None if sheet_id == "sheet-archived" else [sheet_id],
                source_id=sheet_id if sheet_id == "sheet-archived" else "",
            )
            before[sheet_id] = self.sheet_row(sheet_id)

        # A legacy issued version without source IDs still protects its matching month/PI/IACUC.
        self.insert_sheet("sheet-legacy", month="2026-07")
        self.insert_workflow("workflow-legacy", "statement_sent", month="2026-07", source_ids=None)
        before["sheet-legacy"] = self.sheet_row("sheet-legacy")

        # Explicit source IDs must not make every sheet in the same scope immutable.
        self.insert_sheet("sheet-unlisted", month="2026-08")
        self.insert_sheet("sheet-generated", month="2026-09")
        self.conn.commit()

        result = sync_project_derived_fields_after_iacuc_upload(
            self.conn,
            [application()],
            [application(pi="李新", facility="珠")],
            ADMIN,
            "2026-09-16T10:00:00+00:00",
        )

        for sheet_id, original in before.items():
            self.assertEqual(self.sheet_row(sheet_id), original, sheet_id)

        for sheet_id in ("sheet-unlisted", "sheet-generated"):
            updated = self.sheet_row(sheet_id)
            self.assertEqual(updated["pi"], "李新")
            self.assertEqual(updated["payload"]["pi"], "李新")
            self.assertEqual(updated["payload"]["facility"], "珠")
            self.assertEqual(updated["updated_at"], "2026-09-16T10:00:00+00:00")

        snapshot = self.conn.execute(
            "SELECT payload FROM project_sync_snapshots WHERE id = ?", (result["snapshotId"],)
        ).fetchone()
        changed_ids = {item["id"] for item in json.loads(snapshot["payload"])["changes"]}
        self.assertTrue({"sheet-unlisted", "sheet-generated"}.issubset(changed_ids))
        self.assertTrue(changed_ids.isdisjoint(before))

    def test_issued_preview_reads_complete_version_without_live_calculation_and_reverted_workflow_uses_live_data(self):
        self.insert_sheet("sheet-preview", month="2026-10")
        statement, stored_lines = self.insert_workflow(
            "workflow-preview", "statement_sent", month="2026-10", source_ids=["sheet-preview"], amount=321.5
        )
        self.conn.commit()
        request = {
            "month": "2026-10",
            "pi": "王力",
            "sourceType": "quantity_sheet",
            "status": "draft",
            "persist": False,
        }

        with patch(
            "server_app.domains.billing.generation.quantity_sheet_statement_lines",
            side_effect=AssertionError("issued preview must not read live quantity sheets"),
        ):
            preview, lines, audits = generate_billing_statement_by_pi(self.conn, request, ADMIN)
        self.assertEqual(preview, statement)
        self.assertEqual(lines, stored_lines)
        self.assertEqual(audits, [])

        with self.assertRaisesRegex(PermissionError, "请先登录"):
            generate_billing_statement_by_pi(self.conn, request, None)

        self.conn.execute(
            "UPDATE billing_workflows SET workflow_status = 'statement_generated' WHERE id = 'workflow-preview'"
        )
        self.conn.commit()
        live_lines = [
            {
                "id": "live-line",
                "date": "2026-10-01",
                "animalCount": 0,
                "cageCount": 2,
                "freeCages": 0,
                "billableCages": 2,
                "tier1BillableCages": 2,
                "tier2BillableCages": 0,
                "amount": 88,
                "cumulative": 88,
                "iacucBreakdown": [],
                "quantitySheetRowIds": [],
            }
        ]
        with patch(
            "server_app.domains.billing.generation.quantity_sheet_statement_lines", return_value=live_lines
        ) as calculator:
            preview, lines, _ = generate_billing_statement_by_pi(self.conn, request, ADMIN)
        calculator.assert_called_once()
        self.assertEqual(preview["totalAmount"], 88)
        self.assertEqual(lines, live_lines)

    def test_feeding_notice_freezes_reviewed_content_before_writing_a_formal_workflow(self):
        sheet = self.insert_sheet("reviewed-sheet", month="2026-11")
        self.conn.commit()
        scope = {"month": "2026-11", "pi": "王力", "sourceType": "quantity_sheet", "persist": False}
        first, _, _ = generate_billing_statement_by_pi(self.conn, scope, ADMIN)
        second, _, _ = generate_billing_statement_by_pi(self.conn, scope, ADMIN)
        self.assertEqual(first["documentNumber"], "草稿／未发起")
        self.assertEqual(first["sourceVersions"], second["sourceVersions"])

        sheet["updatedAt"] = "2026-09-03T00:00:00+00:00"
        sheet["initialCageCount"] = 12
        self.conn.execute(
            "UPDATE quantity_sheets SET updated_at = ?, payload = ? WHERE id = ?",
            (sheet["updatedAt"], json.dumps(sheet), sheet["id"]),
        )
        self.conn.commit()
        write = {**scope, "persist": True, "initiate": True, "sourceVersions": first["sourceVersions"]}
        with self.assertRaisesRegex(StaleWriteError, "结算内容已更新"), self.conn:
            generate_billing_statement_by_pi(self.conn, write, ADMIN)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM billing_workflows").fetchone()[0], 0)

        refreshed, _, _ = generate_billing_statement_by_pi(self.conn, scope, ADMIN)
        self.assertNotEqual(first["totalAmount"], refreshed["totalAmount"])
        issued, _, _ = generate_billing_statement_by_pi(
            self.conn, {**write, "sourceVersions": refreshed["sourceVersions"]}, ADMIN
        )
        self.conn.commit()
        self.assertEqual(issued["totalAmount"], refreshed["totalAmount"])
        self.assertTrue(issued["documentNumber"])
        self.assertNotEqual(issued["documentNumber"], "草稿／未发起")
        frozen, _, _ = generate_billing_statement_by_pi(self.conn, scope, ADMIN)
        self.assertEqual(frozen["documentNumber"], issued["documentNumber"])
        with self.assertRaisesRegex(StaleWriteError, "该结算已发起"), self.conn:
            generate_billing_statement_by_pi(self.conn, {**write, "sourceVersions": refreshed["sourceVersions"]}, ADMIN)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM billing_statement_versions").fetchone()[0], 1)

    def test_issued_workflow_with_missing_active_version_fails_instead_of_recalculating(self):
        workflow = {
            "id": "workflow-missing-version",
            "iacucs": [IACUC],
            "month": "2026-11",
            "pi": "王力",
            "sourceType": "pi_merged_quantity_sheet",
            "workflowStatus": "statement_sent",
            "currentVersionId": "missing-version",
            "currentVersionNo": 1,
        }
        self.conn.execute(
            """
            INSERT INTO billing_workflows (
                id, business_key, iacuc, month, source_type, workflow_status,
                current_version_id, current_version_no, latest_event_at, payload
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                workflow["id"],
                "pi|pi::王力|2026-11|pi_merged_quantity_sheet|missing",
                "pi::王力",
                "2026-11",
                "pi_merged_quantity_sheet",
                "statement_sent",
                "missing-version",
                1,
                "2026-09-02T00:00:00+00:00",
                json.dumps(workflow, ensure_ascii=False),
            ),
        )
        self.conn.commit()
        with self.assertRaisesRegex(ValueError, "结算版本缺失"):
            generate_billing_statement_by_pi(
                self.conn,
                {"month": "2026-11", "pi": "王力", "sourceType": "quantity_sheet", "persist": False},
                ADMIN,
            )

    def test_same_month_pi_quantity_sheet_previews_are_bound_to_the_requested_source(self):
        self.insert_sheet("sheet-a", month="2026-12", iacuc="Z-A")
        statement_a, lines_a = self.insert_workflow(
            "workflow-sheet-a",
            "statement_sent",
            month="2026-12",
            iacuc="Z-A",
            source_type="quantity_sheet",
            source_id="sheet-a",
            amount=101,
        )
        self.insert_sheet("sheet-b", month="2026-12", iacuc="Z-B")
        statement_b, lines_b = self.insert_workflow(
            "workflow-sheet-b",
            "statement_sent",
            month="2026-12",
            iacuc="Z-B",
            source_type="quantity_sheet",
            source_ids=["sheet-b"],
            amount=202,
        )
        self.conn.commit()

        with patch(
            "server_app.domains.billing.generation.quantity_sheet_statement_lines",
            side_effect=AssertionError("issued sheet preview must not read live quantity sheets"),
        ):
            preview_a, preview_a_lines, _ = generate_quantity_sheet_statement(
                self.conn, "sheet-a", {"persist": False}, ADMIN
            )
            preview_b, preview_b_lines, _ = generate_quantity_sheet_statement(
                self.conn, "sheet-b", {"persist": False}, ADMIN
            )
        self.assertEqual((preview_a, preview_a_lines), (statement_a, lines_a))
        self.assertEqual((preview_b, preview_b_lines), (statement_b, lines_b))

    def test_cage_map_preview_uses_iacuc_frozen_version_with_or_without_pi(self):
        statement_a, lines_a = self.insert_workflow(
            "workflow-cage-a",
            "statement_sent",
            month="2027-02",
            iacuc="Z-CAGE-A",
            source_type="cage_map",
            amount=303,
        )
        self.insert_workflow(
            "workflow-cage-b",
            "statement_sent",
            month="2027-02",
            iacuc="Z-CAGE-B",
            source_type="cage_map",
            amount=404,
        )
        self.conn.commit()
        no_live_read = patch(
            "server_app.composition.read_occupancies_for_billing",
            side_effect=AssertionError("issued cage-map preview must not read live occupancies"),
        )
        with no_live_read:
            without_pi = generate_billing_statement(
                self.conn, {"iacuc": "Z-CAGE-A", "month": "2027-02", "persist": False}, ADMIN
            )
            with_pi = generate_billing_statement(
                self.conn,
                {"iacuc": "Z-CAGE-A", "month": "2027-02", "pi": "王力", "persist": False},
                ADMIN,
            )
        self.assertEqual(without_pi[:2], (statement_a, lines_a))
        self.assertEqual(with_pi[:2], (statement_a, lines_a))

    def download_statement(self, payload, generate=generate_billing_statement_by_pi):
        handler = Mock(path=f"/api/billing-settlements/pdf?{urlencode(payload)}")
        handler.require_user.return_value = ADMIN
        download_billing_statement_pdf(
            handler,
            connect_db=lambda: self.conn,
            list_quantity_sheets_by_month_pi=lambda *_: [{"id": "included"}],
            validate_permission=Mock(),
            generate_statement=generate,
            clean_text=lambda value: value if value is not None else "",
        )
        return handler

    def test_issued_pdf_renders_frozen_version_without_live_generation_and_keys_by_version(self):
        statement, stored_lines = self.insert_workflow(
            "workflow-pdf", "statement_sent", month="2026-12", source_ids=["sheet-pdf"], amount=456.7
        )
        self.conn.commit()
        payload = {"month": "2026-12", "pi": "王力", "sourceType": "quantity_sheet"}
        generated = Mock(side_effect=AssertionError("issued PDF must not regenerate from live data"))
        cache_keys = []

        def render_cached(key, render):
            cache_keys.append(key)
            return render()

        with (
            patch("server_app.web.pdf_exports.pdf_export_cache.render_cached", side_effect=render_cached),
            patch(
                "server_app.web.pdf_exports.render_billing_statement_pdf", return_value=b"%PDF snapshot"
            ) as render_pdf,
        ):
            response = self.download_statement(payload, generate=generated)
            body = response.send_download.call_args.args[0]

        self.assertEqual(body, b"%PDF snapshot")
        self.assertEqual(cache_keys, [_frozen_pdf_cache_key((statement, stored_lines))])
        render_pdf.assert_called_once_with(statement, stored_lines)
        generated.assert_not_called()

        revised_statement = {**statement, "id": "version-workflow-pdf-v2", "versionId": "version-workflow-pdf-v2"}
        self.assertNotEqual(
            _frozen_pdf_cache_key((statement, stored_lines)), _frozen_pdf_cache_key((revised_statement, stored_lines))
        )
        regenerated_statement = {**statement, "totalAmount": 900}
        self.assertNotEqual(
            _frozen_pdf_cache_key((statement, stored_lines)),
            _frozen_pdf_cache_key((regenerated_statement, stored_lines)),
        )
        regenerated_lines = [{**line, "amount": 900, "cumulative": 900} for line in stored_lines]
        self.assertNotEqual(
            _frozen_pdf_cache_key((statement, stored_lines)), _frozen_pdf_cache_key((statement, regenerated_lines))
        )

    def test_queued_issued_pdf_captures_snapshot_before_source_change_or_revert(self):
        self.insert_sheet("sheet-queued", month="2027-01")
        statement, stored_lines = self.insert_workflow(
            "workflow-queued", "statement_sent", month="2027-01", source_ids=["sheet-queued"], amount=789
        )
        self.conn.commit()
        captured = {}

        def enqueue_artifact(**kwargs):
            captured.update(kwargs)
            return "queued-job"

        generated = Mock(side_effect=AssertionError("queued issued PDF must not regenerate from live data"))
        with patch("server_app.web.pdf_exports.pdf_export_cache.enqueue_artifact", side_effect=enqueue_artifact):
            job = _enqueue_billing_pdf(
                "2027-01",
                "王力",
                ADMIN["id"],
                connect_db=lambda: self.conn,
                generate_statement=generated,
                actor=ADMIN,
            )
        self.assertEqual(job, "queued-job")
        self.assertEqual(captured["key"], _frozen_pdf_cache_key((statement, stored_lines)))

        self.conn.execute(
            "UPDATE quantity_sheets SET pi = ?, updated_at = ? WHERE id = ?", ("李新", "2027-01-02", "sheet-queued")
        )
        self.conn.execute(
            "UPDATE billing_workflows SET workflow_status = 'statement_generated' WHERE id = ?", ("workflow-queued",)
        )
        self.conn.commit()
        with patch(
            "server_app.web.pdf_exports.render_billing_statement_pdf", return_value=b"%PDF queued"
        ) as render_pdf:
            self.assertEqual(captured["render"](), b"%PDF queued")
        render_pdf.assert_called_once_with(statement, stored_lines, priority=0)
        generated.assert_not_called()

    def test_batch_pdf_queue_keeps_issued_documents_after_their_workflows_are_reverted(self):
        first_statement, first_lines = self.insert_workflow(
            "workflow-batch-first", "statement_sent", month="2027-03", pi="王力", amount=111
        )
        second_statement, second_lines = self.insert_workflow(
            "workflow-batch-second", "statement_sent", month="2027-03", pi="李新", amount=222
        )
        self.conn.commit()
        captured = {}

        def enqueue_batch(**kwargs):
            captured.update(kwargs)
            return "batch-job"

        generated = Mock(side_effect=AssertionError("issued batch PDF must not regenerate from live data"))
        requested = [
            {"month": "2027-03", "pi": "王力", "sourceType": "quantity_sheet"},
            {"month": "2027-03", "pi": "李新", "sourceType": "quantity_sheet"},
        ]
        with patch("server_app.web.pdf_exports.pdf_export_cache.enqueue_batch", side_effect=enqueue_batch):
            job = _start_billing_export(
                requested,
                ADMIN,
                lambda: self.conn,
                lambda *_: (_ for _ in ()).throw(AssertionError("issued batch must not inspect live sheets")),
                lambda *_: None,
                generated,
                str,
            )
        self.assertEqual(job, "batch-job")

        self.conn.execute("UPDATE billing_workflows SET workflow_status = 'statement_generated'")
        self.conn.commit()
        progress = Mock()
        with (
            patch("server_app.web.pdf_exports.pdf_export_cache.render_cached", side_effect=lambda _, render: render()),
            patch(
                "server_app.web.pdf_exports.render_billing_statement_pdf", side_effect=[b"first", b"second"]
            ) as render_pdf,
            patch("server_app.web.pdf_exports.build_pdf_zip", return_value=b"zip") as build_zip,
        ):
            self.assertEqual(captured["render"](progress), b"zip")
        render_pdf.assert_has_calls(
            [
                unittest.mock.call(first_statement, first_lines),
                unittest.mock.call(second_statement, second_lines),
            ]
        )
        build_zip.assert_called_once_with(
            [
                (unittest.mock.ANY, b"first"),
                (unittest.mock.ANY, b"second"),
            ]
        )
        progress.assert_has_calls([unittest.mock.call(1), unittest.mock.call(2)])
        generated.assert_not_called()

    def test_settlement_archive_pairs_frozen_sources_with_its_pdf_and_keeps_a_month_without_attachments(self):
        self.insert_sheet("included", month="2027-03")
        self.insert_sheet("excluded", month="2027-03", iacuc="OUTSIDE-FROZEN")
        self.insert_sheet("no-attachment", month="2027-04")
        frozen, lines = self.insert_workflow(
            "archive", "statement_sent", month="2027-03", source_ids=["included"], amount=111
        )
        stored_name = f"{'0' * 32}.pdf"
        for sheet_id in ("included", "excluded"):
            save_paper_attachment(self.conn, sheet_id, stored_name, "2027-03-31", ADMIN["id"])
        self.conn.commit()

        requests = [{"month": month, "pi": "王力", "sourceType": "quantity_sheet"} for month in ("2027-03", "2027-04")]
        generate = Mock(wraps=generate_billing_statement_by_pi)

        def queue_archive():
            return enqueue_settlement_paper_zip(
                [*requests, requests[0]],
                ADMIN,
                connect_db=lambda: self.conn,
                generate_statement=generate,
                validate_permission=Mock(),
                render_summary=_render_billing_summary_pdf,
            )

        with (
            tempfile.TemporaryDirectory() as root,
            patch("server_app.domains.quantity.paper_attachments.PAPER_ATTACHMENT_ROOT", Path(root)),
            patch("server_app.web.pdf_exports.render_billing_statement_pdf") as render,
        ):
            root = Path(root)
            original = root / stored_name
            original.write_bytes(b"%PDF paper")
            cache = PdfExportCache(root / "cache")
            with (
                patch("server_app.web.pdf_exports.pdf_export_cache", cache),
                patch("server_app.web.paper_attachment_exports.pdf_export_cache", cache),
                patch.object(cache, "_submit") as submit,
            ):
                with (
                    patch.object(cache, "_admit_locked", side_effect=RuntimeError("queue full")),
                    self.assertRaisesRegex(RuntimeError, "queue full"),
                ):
                    queue_archive()
                self.assertEqual(list(root.glob(".paper-export-*")), [])
                generate.reset_mock()
                job = queue_archive()
                self.assertEqual(job.total, 2)
                _, queued = submit.call_args.args
                self.assertEqual(len(list(root.glob(".paper-export-*"))), 1)

                self.conn.execute("UPDATE billing_workflows SET workflow_status = 'statement_generated'")
                replacement = f"{'1' * 32}.pdf"
                (root / replacement).write_bytes(b"%PDF updated paper")
                save_paper_attachment(self.conn, "included", replacement, "2027-04-01", ADMIN["id"])
                self.conn.commit()
                original.unlink()

                render.side_effect = [b"%PDF frozen cached", b"%PDF draft cached"]
                cache.render_cached(_frozen_pdf_cache_key((frozen, lines)), lambda: render(frozen, lines))
                with patch.object(cache, "enqueue_artifact") as warmup:
                    _enqueue_billing_pdf(
                        "2027-04",
                        "王力",
                        ADMIN["id"],
                        connect_db=lambda: self.conn,
                        generate_statement=generate_billing_statement_by_pi,
                        actor=ADMIN,
                        priority=PDF_PRIORITY_WARM,
                    )
                warm_task = warmup.call_args.kwargs
                cache.render_cached(warm_task["key"], warm_task["render"])
                render.reset_mock(side_effect=True)
                queued()
                render.assert_not_called()
                self.assertEqual(list(root.glob(".paper-export-*")), [])
                self.assertEqual(job.completed, 2)
                output = io.BytesIO(cache.read_job(job))

        self.assertEqual(generate.call_count, 1)
        self.assertEqual(generate.call_args.args[1]["month"], "2027-04")
        with zipfile.ZipFile(output) as archive:
            paper = f"王力/王力课题组 {IACUC}-数量统计表（2027年03月）测试房间.pdf"
            self.assertEqual(
                {name: archive.read(name) for name in archive.namelist()},
                {
                    paper: b"%PDF paper",
                    "王力/王力课题组实验动物饲养费核算汇总表 2027年03月.pdf": b"%PDF frozen cached",
                    "王力/王力课题组实验动物饲养费核算汇总表 2027年04月.pdf": b"%PDF draft cached",
                },
            )

    def test_settlement_archive_renders_its_snapshot_on_a_mismatched_draft_cache_hit(self):
        self.insert_sheet("included", month="2027-03")
        self.conn.commit()
        scope = {"month": "2027-03", "pi": "王力", "sourceType": "quantity_sheet", "persist": False}
        with (
            tempfile.TemporaryDirectory() as root,
            patch("server_app.web.pdf_exports.render_billing_statement_pdf") as render,
        ):
            cache = PdfExportCache(Path(root))
            with patch("server_app.web.pdf_exports.pdf_export_cache", cache):
                render.side_effect = [b"%PDF ordinary export", b"%PDF package snapshot"]
                with patch.object(cache, "enqueue_artifact") as enqueue:
                    _enqueue_billing_pdf(
                        scope["month"],
                        scope["pi"],
                        ADMIN["id"],
                        connect_db=lambda: self.conn,
                        generate_statement=generate_billing_statement_by_pi,
                        actor=ADMIN,
                        priority=PDF_PRIORITY_WARM,
                    )
                warm = enqueue.call_args.kwargs
                cache.render_cached(warm["key"], warm["render"])
                with patch.object(cache, "_admit_locked", side_effect=AssertionError("warm hit must not queue")):
                    job = _start_billing_export(
                        [scope],
                        ADMIN,
                        lambda: self.conn,
                        lambda *_: [{"id": "included"}],
                        Mock(),
                        generate_billing_statement_by_pi,
                        str,
                    )
                self.assertEqual(job.status, "ready")
                self.assertEqual(
                    self.download_statement(scope).send_download.call_args.args[0],
                    b"%PDF ordinary export",
                )
                statement, lines, _ = generate_billing_statement_by_pi(self.conn, scope, ADMIN)
                snapshot = ({**statement, "owner": "已更新的实验负责人"}, lines)
                self.assertEqual(_render_billing_summary_pdf(scope, snapshot, frozen=False), b"%PDF package snapshot")
                self.assertEqual(_render_billing_summary_pdf(scope, snapshot, frozen=False), b"%PDF package snapshot")
                self.assertEqual(render.call_count, 2)
                key = billing_pdf_cache_key(scope["month"], scope["pi"])
                self.assertEqual(cache.artifact_path(key).read_bytes(), b"%PDF ordinary export")

    def test_single_settlement_zip_requires_current_preview_and_includes_paper_and_summary(self):
        self.insert_sheet("included", month="2027-03")
        self.insert_workflow("archive", "statement_sent", month="2027-03", source_ids=["included"])
        self.conn.commit()
        document = frozen_statement(self.conn, "2027-03", "王力", "pi_merged_quantity_sheet")
        target = {"month": "2027-03", "pi": "王力", "sourceType": "quantity_sheet"}
        current = {**target, "documentVersion": settlement_document_revision(*document)}

        def request(item):
            handler = Mock()
            handler.require_user.return_value = ADMIN
            handler.read_json_body.return_value = {
                "kind": "settlement_paper_attachments",
                "single": True,
                "items": [item],
            }
            start_pdf_export(
                handler,
                connect_db=lambda: self.conn,
                get_quantity_sheet=Mock(),
                list_quantity_sheets_by_month_pi=Mock(),
                validate_permission=Mock(),
                generate_statement=generate_billing_statement_by_pi,
                clean_text=str,
            )
            return handler.send_json.call_args.args

        with (
            tempfile.TemporaryDirectory() as directory,
            patch("server_app.web.pdf_exports._render_billing_summary_pdf", return_value=b"%PDF summary") as render,
        ):
            root = Path(directory)
            cache = PdfExportCache(root / "cache")
            with (
                patch("server_app.domains.quantity.paper_attachments.PAPER_ATTACHMENT_ROOT", root),
                patch("server_app.web.pdf_exports.pdf_export_cache", cache),
                patch("server_app.web.paper_attachment_exports.pdf_export_cache", cache),
                patch.object(cache, "_submit") as submit,
            ):
                self.assertEqual(request(target)[1], 400)
                self.assertEqual(request({**current, "documentVersion": "old"})[1], 409)
                self.assertEqual(request(current)[1], 404)
                submit.assert_not_called()
                stored_name = f"{'0' * 32}.pdf"
                (root / stored_name).write_bytes(b"%PDF paper")
                save_paper_attachment(self.conn, "included", stored_name, "2027-03-31", ADMIN["id"])
                self.conn.commit()
                payload, status = request(current)
                self.assertEqual(status, 202)
                self.assertEqual(payload["filename"], "王力课题组-饲养费结算资料（2027年03月）.zip")
                _, finish = submit.call_args.args
                finish()
                job = cache.get_job(payload["id"], ADMIN)
                with zipfile.ZipFile(io.BytesIO(cache.read_job(job))) as archive:
                    self.assertEqual(
                        {name: archive.read(name) for name in archive.namelist()},
                        {
                            f"王力课题组 {IACUC}-数量统计表（2027年03月）测试房间.pdf": b"%PDF paper",
                            "王力课题组实验动物饲养费核算汇总表 2027年03月.pdf": b"%PDF summary",
                        },
                    )
                render.assert_called_once_with({**target, "persist": False}, document, frozen=True)

    def test_versioned_paper_download_reads_current_sources_and_pins_files(self):
        month = "2027-03"
        self.insert_sheet("included", month=month)
        stored_name = f"{'0' * 32}.pdf"
        save_paper_attachment(self.conn, "included", stored_name, "2027-03-31", ADMIN["id"])
        self.conn.commit()
        target = {"month": month, "pi": "王力", "sourceType": "quantity_sheet", "persist": False}
        statement, lines, _ = generate_billing_statement_by_pi(self.conn, target, ADMIN)
        version = settlement_document_revision(statement, lines)

        def request(document_version):
            handler = Mock()
            handler.require_user.return_value = ADMIN
            handler.wfile = io.BytesIO()
            query = urlencode({"month": month, "pi": "王力", "scope": "statement", "documentVersion": document_version})
            handler.path = f"/api/settlement-candidates/paper-attachments?{query}"
            ReadQuantityActionsMixin.get_settlement_quantity_paper_zip(handler, handler.path)
            return handler

        with (
            tempfile.TemporaryDirectory() as root,
            patch("server_app.web.read_quantity_actions.connect_db", return_value=self.conn),
            patch("server_app.web.read_quantity_actions.app_ports") as ports,
        ):
            ports.return_value.generate_billing_statement_by_pi = generate_billing_statement_by_pi
            stale = request("old")
            self.assertEqual(stale.send_json.call_args.args[1], 409)
            stale.send_response.assert_not_called()

            original = Path(root) / stored_name
            original.write_bytes(b"%PDF paper")

            def remove_original_and_write(rows, output, *, attachment_directory):
                original.unlink()
                write_paper_zip(rows, output, attachment_directory=attachment_directory)

            with (
                patch("server_app.domains.quantity.paper_attachments.PAPER_ATTACHMENT_ROOT", Path(root)),
                patch("server_app.web.read_quantity_actions.write_paper_zip", side_effect=remove_original_and_write),
            ):
                downloaded = request(version)
                downloaded.send_response.assert_called_once_with(200)
                with zipfile.ZipFile(io.BytesIO(downloaded.wfile.getvalue())) as archive:
                    name = f"王力课题组 {IACUC}-数量统计表（2027年03月）测试房间.pdf"
                    self.assertEqual(archive.namelist(), [name])
                    self.assertEqual(archive.read(name), b"%PDF paper")
                self.assertEqual(list(Path(root).iterdir()), [])

    def test_compatibility_pdf_routes_reject_supplied_stale_versions(self):
        self.insert_sheet("included", month="2027-03")
        self.conn.commit()
        item = {"month": "2027-03", "pi": "王力", "sourceType": "quantity_sheet", "documentVersion": ""}
        response = self.download_statement(item)
        response.send_download.assert_not_called()
        self.assertEqual(response.send_json.call_args.args[1], 409)

        handler = Mock()
        handler.require_user.return_value = ADMIN
        handler.read_json_body.return_value = {"items": [{**item, "documentVersion": "old"}]}
        export_billing_statement_pdfs(
            handler,
            connect_db=lambda: self.conn,
            list_quantity_sheets_by_month_pi=lambda *_: [{"id": "included"}],
            validate_permission=Mock(),
            generate_statement=generate_billing_statement_by_pi,
            clean_text=str,
        )
        handler.send_download.assert_not_called()
        self.assertEqual(handler.send_json.call_args.args[1], 409)


if __name__ == "__main__":
    unittest.main()
