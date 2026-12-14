import hashlib
import sqlite3
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import Mock, patch

from PIL import Image
from pypdf import PdfReader, PdfWriter

from server_app.domains.workflow import application as workflow
from server_app.domains.workflow.persistence import insert_billing_workflow
from server_app.legacy import initialize_schema
from server_app.shared import photo_pdf
from server_app.web import reimbursement_actions as web

ACTOR = {"id": "scan-admin", "username": "admin", "displayName": "登记员", "role": "admin"}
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
        insert_billing_workflow(self.conn, {"id": "scan", "workflowStatus": "statement_sent"})
        self.conn.commit()
        self.enterContext(patch.object(web, "connect_db", return_value=self.conn))

    def upload(self, files, *, kind="reimbursement", workflow_id="scan"):
        handler = Mock()
        handler.require_user.return_value = ACTOR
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
