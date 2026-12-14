import hashlib
import sqlite3
import tempfile
import unittest
import zipfile
from io import BytesIO
from pathlib import Path
from unittest.mock import Mock, patch

from PIL import Image
from pypdf import PdfReader, PdfWriter

from server_app.domains.workflow import application as workflow
from server_app.domains.workflow.attachment_exports import workflow_attachment_sources, write_workflow_attachment_zip
from server_app.domains.workflow.payloads import build_version_payload, build_workflow_payload
from server_app.domains.workflow.persistence import insert_billing_version, insert_billing_workflow
from server_app.legacy import get_billing_workflow_detail, initialize_schema, list_billing_workflows_page
from server_app.shared import photo_pdf
from server_app.web import read_billing_actions as reads
from server_app.web import reimbursement_actions as web

ACTOR = {"id": "scan-admin", "username": "admin", "displayName": "登记员", "role": "admin"}
ROOM_ADMIN = {**ACTOR, "id": "room-admin", "role": "room_admin"}
HEIC = Path(__file__).parent / "fixtures" / "quantity-attachment.heic"


def photo(fmt="JPEG", size=(100, 200)):
    output = BytesIO()
    with Image.new("RGB", size, "white") as image:
        image.save(output, fmt)
    return output.getvalue()


def pdf():
    output = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=200)
    writer.write(output)
    return output.getvalue()


class BillingWorkflowAttachmentTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(workflow, "REIMBURSEMENT_ATTACHMENTS_PATH", self.root))
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        initialize_schema(self.conn)
        self.add_workflow("scan")
        self.enterContext(patch.object(web, "connect_db", return_value=self.conn))
        self.enterContext(patch.object(reads, "connect_db", return_value=self.conn))

    def add_workflow(self, workflow_id, source_type="cage_map"):
        at = "2026-12-01T11:00:00+08:00"
        statement = {
            "id": f"version-{workflow_id}",
            "workflowId": workflow_id,
            "month": "2026-11",
            "pi": workflow_id,
            "iacuc": workflow_id,
            "sourceType": source_type,
            "workflowStatus": "statement_sent",
            "totalAmount": 200,
        }
        version = build_version_payload(statement, workflow_id, 1, "active", "statement_sent", at, "", "", "")
        payload = build_workflow_payload(
            workflow_id, workflow_id, "2026-11", source_type, "statement_sent", version, at
        )
        insert_billing_workflow(self.conn, payload)
        insert_billing_version(self.conn, version)
        self.conn.commit()

    def advance(self, status, *, workflow_id="scan", registration=None):
        workflow.update_workflow_status(self.conn, workflow_id, status, ACTOR, "测试", registration)
        self.conn.commit()

    def upload(self, files, *, kind="reimbursement", workflow_id="scan", actor=ACTOR):
        handler = Mock()
        handler.require_user.return_value = actor
        handler.path = f"/api/billing-workflows/{workflow_id}/attachments?kind={kind}"
        handler.headers = {"Content-Type": "multipart/form-data; boundary=scan-boundary"}
        handler.read_raw_body.return_value = (
            b"".join(
                b"--scan-boundary\r\n"
                + f'Content-Disposition: form-data; name="file"; filename="{name}"\r\n\r\n'.encode()
                + body
                + b"\r\n"
                for name, body in files
            )
            + b"--scan-boundary--\r\n"
        )
        web.ReimbursementActionsMixin.handle_billing_workflow_attachment_upload(handler, workflow_id)
        return handler.send_json.call_args.args

    def delete(self, attachment_id, *, workflow_id="scan", actor=ACTOR):
        handler = Mock()
        handler.require_user.return_value = actor
        web.ReimbursementActionsMixin.handle_billing_workflow_attachment_delete(handler, workflow_id, attachment_id)
        return handler.send_json.call_args.args

    def staged(self):
        handler = Mock()
        handler.require_user.return_value = ACTOR
        handler.path = "/api/billing-workflows/scan?view=registration-attachments"
        reads.ReadBillingActionsMixin.get_billing_workflow(handler, handler.path, "scan")
        return handler.send_json.call_args.args[0]

    def assert_registered(self, items):
        expected = [item["id"] for item in items]
        stored = workflow.get_billing_workflow(self.conn, "scan")
        version = workflow.get_billing_version(self.conn, stored["currentVersionId"])
        listed = list_billing_workflows_page(self.conn, {"limit": 10, "offset": 0})["items"]
        for record in (
            stored,
            stored["currentVersion"]["statement"],
            version["statement"],
            get_billing_workflow_detail(self.conn, "scan"),
            next(item for item in listed if item["id"] == "scan"),
        ):
            self.assertEqual([a["id"] for a in record["attachments"]], expected)
        if not items:
            with self.assertRaisesRegex(LookupError, "没有可打包"):
                workflow_attachment_sources(self.conn, "scan")
            return
        _, scans, papers = workflow_attachment_sources(self.conn, "scan")
        output = BytesIO()
        write_workflow_attachment_zip(output, "scan", scans, papers)
        with zipfile.ZipFile(output) as archive:
            self.assertEqual(archive.namelist(), [item["originalName"] for item in items])

    def assert_published(self, items):
        ids = [item["id"] for item in items]
        rows = workflow.list_billing_workflow_attachments(self.conn, "scan")
        self.assertEqual([row["id"] for row in rows], ids)
        events = self.conn.execute(
            "SELECT entity_id FROM audit_events WHERE action='billing_workflow.attachment_uploaded' ORDER BY rowid"
        )
        self.assertEqual([row["entity_id"] for row in events], ids)
        self.assertCountEqual(
            [path.name for path in self.root.rglob("*") if path.is_file()], [item["storedName"] for item in items]
        )

    def test_repeated_file_fields_create_one_ordered_pdf_and_one_audit_event(self):
        payload, status = self.upload(
            [
                ("签字.扫描件.JPEG", photo()),
                ("page.png", photo("PNG", (200, 100))),
                ("手机.heic", HEIC.read_bytes()),
                ("page.webp", photo("WEBP", (50, 100))),
                ("手机.HEIF", HEIC.read_bytes()),
            ]
        )
        self.assertEqual(status, 201, payload)
        item = payload["item"]
        self.assertEqual(item["kind"], "reimbursement")
        self.assertEqual(len(payload["auditLogs"]), 1)
        self.assert_published([item])
        metadata, body = workflow.get_billing_workflow_attachment(self.conn, ACTOR, item["id"])
        self.assertEqual(metadata["originalName"], "签字.扫描件.pdf")
        self.assertEqual(metadata["mimeType"], "application/pdf")
        self.assertEqual(metadata["sizeBytes"], len(body))
        self.assertEqual(item["sha256"], hashlib.sha256(body).hexdigest())
        pages = PdfReader(BytesIO(body)).pages
        self.assertEqual(
            [(float(page.mediabox.width), float(page.mediabox.height)) for page in pages],
            [(48, 96), (96, 48), (30.72, 19.2), (24, 48), (30.72, 19.2)],
        )

    def test_invalid_batches_leave_the_existing_single_pdf_unchanged(self):
        original = ("结算单.pdf", pdf())
        payload, status = self.upload([original], kind="settlement")
        self.assertEqual(status, 201, payload)
        item = payload["item"]
        self.assertEqual(item["kind"], "settlement")
        first = ("phone.jpg", photo())
        invalid_batches = [
            [first, original],
            [original, first],
            [original, original],
            [first, ("fake.jpg", original[1])],
            [first, ("empty.jpg", b"")],
            [first, ("", photo())],
            [first, ("broken.png", b"\x89PNG\r\n\x1a\n")],
            [first, ("invalid.heic", HEIC.read_bytes()[:25])],
            [first, ("movie.heic", HEIC.read_bytes() + b"\x00\x00\x00\x08moov")],
            [first, ("unsupported.gif", photo("GIF"))],
            [first] * 21,
        ]
        for files in invalid_batches:
            with self.subTest(names=[name for name, _ in files]):
                _, status = self.upload(files, kind="settlement")
                self.assertEqual(status, 400)
                self.assert_published([item])
        metadata, body = workflow.get_billing_workflow_attachment(self.conn, ACTOR, item["id"])
        self.assertEqual((metadata["originalName"], body), original)

    def test_batch_limits_apply_across_files_and_to_the_result(self):
        page = ("image.jpg", photo())
        large = bytes(2 * 1024 * 1024)
        with self.assertRaisesRegex(ValueError, "30 MiB"):
            workflow.add_billing_workflow_scan(self.conn, ACTOR, "scan", "settlement", [("image.jpg", large)] * 16)
        with patch.object(photo_pdf, "MAX_ATTACHMENT_PDF_BYTES", 100):
            _, status = self.upload([page, page])
            self.assertEqual(status, 400)
        self.assert_published([])
        payload, status = self.upload([page] * 20)
        self.assertEqual(status, 201, payload)
        self.assert_published([payload["item"]])
        _, body = workflow.get_billing_workflow_attachment(self.conn, ACTOR, payload["item"]["id"])
        self.assertEqual(len(PdfReader(BytesIO(body)).pages), 20)

    def test_merge_and_audit_failures_publish_nothing_and_can_be_retried(self):
        files = [("a.jpg", photo()), ("b.png", photo("PNG"))]
        with patch.object(photo_pdf.subprocess, "run", side_effect=FileNotFoundError):
            _, status = self.upload(files)
            self.assertEqual(status, 503)
        self.assert_published([])
        write_events = workflow.write_audit_events

        def fail_after_insert(conn, events):
            write_events(conn, events)
            raise RuntimeError("audit failed")

        with (
            patch.object(workflow, "write_audit_events", side_effect=fail_after_insert),
            self.assertRaisesRegex(RuntimeError, "audit failed"),
        ):
            self.upload(files)
        self.assert_published([])
        payload, status = self.upload(files)
        self.assertEqual(status, 201, payload)
        self.assert_published([payload["item"]])

    def test_login_workflow_and_kind_checks_precede_photo_conversion(self):
        handler = Mock()
        handler.require_user.return_value = None
        web.ReimbursementActionsMixin.handle_billing_workflow_attachment_upload(handler, "scan")
        handler.read_raw_body.assert_not_called()
        with patch.object(workflow, "compose_attachment_pdf") as compose:
            files = [("image.jpg", photo())] * 2
            self.assertEqual(self.upload(files, workflow_id="unknown")[1], 404)
            self.assertEqual(self.upload(files, kind="other")[1], 400)
            compose.assert_not_called()
        self.assert_published([])

    def test_delete_staged_scan_requires_login_authorization_and_matching_workflow(self):
        self.add_workflow("other")
        original = pdf()
        item = self.upload([("first.pdf", original)], actor=ROOM_ADMIN)[0]["item"]
        handler = Mock()
        handler.require_user.return_value = None
        web.ReimbursementActionsMixin.handle_billing_workflow_attachment_delete(handler, "scan", item["id"])
        handler.send_json.assert_not_called()
        denied = {**ACTOR, "role": "viewer"}
        self.assertEqual(self.upload([("denied.pdf", original)], actor=denied)[1], 403)
        self.assertEqual(self.delete(item["id"], actor=denied)[1], 403)
        self.assertEqual(self.delete(item["id"], workflow_id="other")[1], 404)
        self.assertEqual(self.delete(item["id"], workflow_id="missing")[1], 404)
        self.assertEqual(self.delete("unknown")[1], 404)
        self.assertEqual(self.staged()["workflowStatus"], "statement_sent")
        self.assertEqual([a["id"] for a in self.staged()["items"]], [item["id"]])
        self.assertEqual(workflow.get_billing_workflow_attachment(self.conn, ACTOR, item["id"])[1], original)
        result, status = self.delete(item["id"], actor=ROOM_ADMIN)
        self.assertEqual(status, 200)
        self.assertEqual((result["workflowId"], result["attachmentId"]), ("scan", item["id"]))
        self.assertEqual(result["auditLogs"][0]["action"], "billing_workflow.attachment_deleted")
        self.assertEqual(self.staged()["items"], [])
        self.assertEqual(self.delete(item["id"])[1], 404)
        self.assertFalse(workflow.workflow_attachment_path("scan", item["storedName"]).exists())
        with self.assertRaises(LookupError):
            workflow.get_billing_workflow_attachment(self.conn, ACTOR, item["id"])
        events = self.conn.execute("SELECT action FROM audit_events WHERE entity_id=? ORDER BY rowid", (item["id"],))
        self.assertEqual(
            [row["action"] for row in events],
            ["billing_workflow.attachment_uploaded", "billing_workflow.attachment_deleted"],
        )

    def test_registered_replacement_updates_all_projections_zip_and_late_claims(self):
        old = self.upload([("old.pdf", pdf())], kind="settlement")[0]["item"]
        self.advance("statement_archived", registration={"signedStatementReturned": True})
        self.assert_registered([old])
        receipt = self.upload([("claim.pdf", pdf())], actor=ROOM_ADMIN)[0]["item"]
        self.assert_registered([old, receipt])
        self.assertEqual(self.delete(old["id"], actor=ROOM_ADMIN)[1], 200)
        self.assert_registered([receipt])
        replacement = self.upload([("new.pdf", pdf())], kind="settlement")[0]["item"]
        self.assert_registered([receipt, replacement])
        self.assertEqual(self.delete(receipt["id"])[1], 200)
        self.assert_registered([replacement])
        updated, _, _ = workflow.record_archived_reimbursement(
            self.conn, "scan", [{"formNo": "BX-1", "amount": 200}], ACTOR
        )
        self.conn.commit()
        self.assertEqual([item["id"] for item in updated["attachments"]], [replacement["id"]])
        self.assertEqual(self.delete(replacement["id"])[1], 200)
        self.assert_registered([])
        detail = get_billing_workflow_detail(self.conn, "scan")
        self.assertEqual(detail["receivedAmount"], 200)
        self.assertEqual(detail["reimbursementFormNos"], ["BX-1"])
        self.assertTrue(detail["signedStatementReturned"])

    def test_technical_statement_must_have_a_readable_replacement_before_removal(self):
        self.add_workflow("technical", "pi_merged_technical_service")

        def add(name):
            return self.upload([(name, pdf())], kind="settlement", workflow_id="technical")[0]["item"]

        def remove(item):
            return self.delete(item["id"], workflow_id="technical")[1]

        first = add("first.pdf")
        self.assertEqual(remove(first), 200)
        old = add("registered.pdf")
        self.advance(
            "statement_archived",
            workflow_id="technical",
            registration={"signedStatementReturned": True, "requireReturnAttachments": True},
        )
        self.assertEqual(remove(old), 409)
        new = add("replacement.pdf")
        self.assertEqual(remove(old), 200)
        missing = add("unavailable.pdf")
        workflow.workflow_attachment_path("technical", missing["storedName"]).unlink()
        self.assertEqual(remove(new), 409)
        self.assertEqual(remove(missing), 200)
        self.assertEqual(
            [a["id"] for a in get_billing_workflow_detail(self.conn, "technical")["attachments"]], [new["id"]]
        )

    def test_lock_blocks_both_scan_writes_even_with_lock_permission_then_unlock_restores_them(self):
        actor = {**ACTOR, "billingLockAllowed": True}
        for stage in ("statement_sent", "statement_archived"):
            if stage == "statement_archived":
                self.advance(stage, registration={"signedStatementReturned": True})
            item = self.upload([("first.pdf", pdf())], actor=actor)[0]["item"]
            self.advance("statement_locked")
            self.assertEqual(self.staged()["workflowStatus"], "statement_locked")
            self.assertEqual(self.upload([("second.pdf", pdf())], actor=actor)[1], 409)
            self.assertEqual(self.delete(item["id"], actor=actor)[1], 409)
            self.assertEqual([a["id"] for a in self.staged()["items"]], [item["id"]])
            self.advance(stage)
            self.assertEqual(self.delete(item["id"], actor=actor)[1], 200)
            replacement = self.upload([("second.pdf", pdf())], actor=actor)[0]["item"]
            self.assertEqual(self.delete(replacement["id"], actor=actor)[1], 200)

    def test_lock_during_conversion_discards_the_unpublished_file(self):
        prepare = workflow._prepare_scan_pdf

        def lock_after_conversion(files):
            result = prepare(files)
            self.assertFalse(self.conn.in_transaction)
            self.advance("statement_locked")
            return result

        with patch.object(workflow, "_prepare_scan_pdf", side_effect=lock_after_conversion):
            self.assertEqual(self.upload([("page.jpg", photo())])[1], 409)
        self.assert_published([])
        self.assertEqual(self.staged()["workflowStatus"], "statement_locked")

    def test_locked_late_claim_does_not_import_staged_files_and_reverted_registration_can_delete_them(self):
        item = self.upload([("staged.pdf", pdf())])[0]["item"]
        self.advance("statement_locked")
        updated, version, _ = workflow.record_archived_reimbursement(
            self.conn, "scan", [{"formNo": "late", "amount": 50}], ACTOR
        )
        self.conn.commit()
        self.assertEqual(updated["attachments"], [])
        self.assertFalse(version["statement"].get("attachments"))
        self.assertEqual([scan["id"] for scan in self.staged()["items"]], [item["id"]])
        self.advance("statement_sent")
        self.advance("statement_archived", registration={"signedStatementReturned": True})
        self.assert_registered([item])
        self.advance("statement_sent")
        self.assertEqual(self.delete(item["id"])[1], 200)
        self.assert_registered([])
        self.advance("statement_generated")
        self.assertEqual(self.upload([("new.pdf", pdf())])[1], 409)

    def test_delete_and_registered_upload_rollback_on_audit_failure(self):
        body = pdf()
        item = self.upload([("keep.pdf", body)])[0]["item"]
        self.advance("statement_archived", registration={"signedStatementReturned": True})
        with patch.object(workflow, "write_audit_events", side_effect=RuntimeError("audit failed")):
            with self.assertRaisesRegex(RuntimeError, "audit failed"):
                self.delete(item["id"])
            with self.assertRaisesRegex(RuntimeError, "audit failed"):
                self.upload([("failed.pdf", pdf())])
        self.assert_published([item])
        self.assert_registered([item])
        self.assertEqual(workflow.get_billing_workflow_attachment(self.conn, ACTOR, item["id"])[1], body)

    def test_symlink_cannot_redirect_deletion_into_another_storage_directory(self):
        item = self.upload([("scan.pdf", pdf())])[0]["item"]
        folder = self.root / "workflows" / "scan"
        moved = folder.rename(self.root / "other")
        folder.symlink_to(moved, target_is_directory=True)
        self.assertEqual(self.delete(item["id"])[1], 404)
        self.assertTrue((moved / item["storedName"]).is_file())
        self.assertEqual(self.staged()["items"], [])
