import sqlite3
import tempfile
import unittest
import zipfile
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from PIL import Image
from pillow_heif import from_pillow
from pypdf import PdfReader, PdfWriter

from server_app.composition import generate_billing_statement_by_pi
from server_app.domains.quantity import application as quantity
from server_app.domains.quantity import paper_attachments as paper
from server_app.domains.quantity.facade import get_quantity_sheet
from server_app.legacy import initialize_schema
from server_app.repositories.quantity_paper_attachments import attachment_rows_for_scopes, stored_name
from server_app.shared import photo_pdf
from server_app.shared.concurrency import StaleWriteError
from server_app.web import handler_support

ACTOR = {"id": "paper-admin", "username": "admin", "displayName": "登记员", "role": "admin"}
HEIC_FIXTURE = Path(__file__).parent / "fixtures" / "quantity-attachment.heic"


def photo(width, height):
    out = BytesIO()
    with Image.new("RGB", (width, height), "white") as image:
        image.save(out, "PNG")
    return out.getvalue()


def pdf():
    output = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=111, height=222)
    writer.add_blank_page(width=333, height=444)
    writer.write(output)
    return output.getvalue()


class QuantityPaperAttachmentsTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.enterContext(patch.object(paper, "PAPER_ATTACHMENT_ROOT", self.root))
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        initialize_schema(self.conn)
        self.conn.commit()
        self.addCleanup(self.conn.close)

    def save(self, identity, files, *, room="8014", month="2026-11"):
        sheet = {"id": identity, "pi": "张三", "month": month, "iacuc": "Z2026001", "roomName": room}
        with paper.prepare_paper_attachment(files) as attachment, self.conn:
            quantity.save_quantity_sheet(self.conn, {"sheet": sheet}, ACTOR, paper_attachment=attachment)

    def test_mixed_pages_keep_order_and_zip_uses_sheet_scope_and_distinct_names(self):
        self.save("a", [("first.png", photo(100, 200)), ("existing.pdf", pdf()), ("last.png", photo(200, 100))])
        self.save("b", [("same-filename.pdf", pdf())])
        self.save("c", [("other-room.pdf", pdf())], room="8015")
        self.save("d", [("other-month.pdf", pdf())], month="2026-10")
        self.save("e", [])

        rows = attachment_rows_for_scopes(self.conn, [("2026-11", "张三")])
        self.assertEqual([row["id"] for row in rows], ["a", "b", "c"])
        archive = BytesIO()
        paper.write_paper_zip(rows, archive)
        with zipfile.ZipFile(archive) as zipped:
            names = zipped.namelist()
            self.assertEqual(
                names,
                [
                    "张三课题组 Z2026001-数量统计表（2026年11月）8014.pdf",
                    "张三课题组 Z2026001-数量统计表（2026年11月）8014 (2).pdf",
                    "张三课题组 Z2026001-数量统计表（2026年11月）8015.pdf",
                ],
            )
            pages = PdfReader(BytesIO(zipped.read(names[0]))).pages
            self.assertEqual(
                [(float(page.mediabox.width), float(page.mediabox.height)) for page in pages],
                [(48.0, 96.0), (111.0, 222.0), (333.0, 444.0), (96.0, 48.0)],
            )

    def test_mixed_attachment_zip_keeps_scan_names_flat_and_case_insensitively_unique(self):
        output = BytesIO()
        with paper.open_paper_zip(output, grouped=False) as archive:
            archive.add_file(BytesIO(b"scan one"), "../报销单.JPEG")
            archive.add_file(BytesIO(b"scan two"), "../报销单.jpeg")
        with zipfile.ZipFile(output) as zipped:
            self.assertEqual(zipped.namelist(), ["_报销单.JPEG", "_报销单 (2).jpeg"])
            self.assertEqual(zipped.read("_报销单.JPEG"), b"scan one")
            self.assertEqual(zipped.read("_报销单 (2).jpeg"), b"scan two")

    def test_invalid_input_and_rolled_back_save_leave_existing_attachment_intact(self):
        self.save("a", [("original.pdf", pdf())])
        original = stored_name(self.conn, "a")
        with self.assertRaisesRegex(ValueError, "纸质附件仅支持 PDF、JPEG、PNG、WebP、HEIC 或 HEIF"):
            self.save("a", [("wrong.pdf", b"not an attachment")])
        with (
            patch.object(quantity, "write_audit_events", side_effect=StaleWriteError("save failed")),
            self.assertRaisesRegex(StaleWriteError, "save failed"),
        ):
            self.save("a", [("replacement.pdf", pdf())])
        self.assertEqual(stored_name(self.conn, "a"), original)
        self.assertEqual([path.name for path in self.root.iterdir()], [original])

        self.save("a", [("replacement.pdf", pdf())])
        replacement = stored_name(self.conn, "a")
        self.assertNotEqual(replacement, original)
        self.assertEqual([path.name for path in self.root.iterdir()], [replacement])

    def test_real_heic_and_transparent_webp_keep_order_in_downloadable_pdf(self):
        webp = BytesIO()
        with Image.new("RGBA", (30, 50), (30, 70, 130, 0)) as image:
            image.save(webp, "WEBP", lossless=True)
        self.save("phone", [("phone.heic", HEIC_FIXTURE.read_bytes()), ("scanned.webp", webp.getvalue())])
        output = self.root / stored_name(self.conn, "phone")
        pages = PdfReader(output).pages
        self.assertEqual(
            [(float(page.mediabox.width), float(page.mediabox.height)) for page in pages],
            [(30.72, 19.2), (14.4, 24.0)],
        )
        self.assertEqual(pages[1].images[0].image.getpixel((0, 0)), (255, 255, 255))

    def test_corrupt_photo_over_limit_photo_and_multiple_images_keep_original_attachment(self):
        self.save("guarded", [("original.pdf", pdf())])
        original = stored_name(self.conn, "guarded")
        heic = HEIC_FIXTURE.read_bytes()
        invalid_inputs = [
            ("invalid.heic", heic[:25], "照片无法读取"),
            ("photo-with-track.heic", heic + b"\x00\x00\x00\x08moov", "须包含一张静态图片"),
        ]
        with Image.new("RGB", (64, 40), "red") as first, Image.new("RGB", (64, 40), "blue") as second:
            webp = BytesIO()
            first.save(webp, "WEBP", save_all=True, append_images=[second], duration=100)
            invalid_inputs.append(("animated.webp", webp.getvalue(), "须包含一张静态图片"))
            heif = from_pillow(first)
            heif.add_from_pillow(second)
            output = BytesIO()
            heif.save(output)
            invalid_inputs.append(("multiple.heif", output.getvalue(), "须包含一张静态图片"))
        for filename, body, message in invalid_inputs:
            with self.subTest(filename=filename), self.assertRaisesRegex(ValueError, message):
                self.save("guarded", [(filename, body)])
        with patch.object(photo_pdf, "MAX_PHOTO_PIXELS", 100), self.assertRaisesRegex(ValueError, "3200 万像素"):
            self.save("guarded", [("phone.heic", heic)])
        self.assertEqual(stored_name(self.conn, "guarded"), original)
        self.assertEqual([path.name for path in self.root.iterdir()], [original])

    def save_via_handler(self, payload, *, sheet_id="a", invalidate=None, files=None):
        handler = Mock()
        handler.require_user.return_value = ACTOR
        handler.read_json_body.return_value = payload
        handler.headers = {"Content-Type": "application/json" if files is None else "multipart/form-data"}
        ports = SimpleNamespace(
            save_quantity_sheet=quantity.save_quantity_sheet,
            generate_billing_statement_by_pi=None,
        )
        with (
            patch.object(handler_support, "connect_db", return_value=self.conn),
            patch.object(handler_support, "app_ports", return_value=ports),
            patch.object(handler_support, "invalidate_quantity_sheet_candidate_snapshots", side_effect=invalidate),
            patch.object(handler_support, "invalidate_pdf_cache_for_sheets"),
            patch.object(handler_support, "schedule_pdf_cache_refresh"),
            patch.object(handler_support, "parse_multipart_files_with_payload", return_value=(b"", files)),
            patch.object(handler_support, "parse_json_object", return_value=payload),
        ):
            handler_support.HandlerSupportMixin.handle_quantity_sheet_save(handler, sheet_id)
        return handler.send_json.call_args.args

    def test_paper_is_optional_on_create_and_edit_even_for_legacy_clients(self):
        sheet = {"id": "a", "pi": "张三", "month": "2026-11", "iacuc": "Z2026001", "roomName": "8014"}
        body = {"sheet": sheet, "requirePaperAttachment": True}
        created, status = self.save_via_handler(body, sheet_id=None)
        self.assertEqual(status, 201)
        self.assertIsNone(created["item"]["paperAttachment"])
        body["expectedUpdatedAt"] = created["item"]["updatedAt"]
        body["sheet"] = {**sheet, "funding": "项目调整"}
        edited, status = self.save_via_handler(body)
        self.assertEqual(status, 200)
        self.assertEqual(edited["item"]["funding"], "项目调整")
        self.assertIsNone(edited["item"]["paperAttachment"])
        self.assertIsNone(stored_name(self.conn, "a"))
        body["expectedUpdatedAt"] = edited["item"]["updatedAt"]

        response, status = self.save_via_handler(body, files=[("paper.pdf", pdf())])
        self.assertEqual(status, 200)
        original = stored_name(self.conn, "a")
        self.assertTrue((self.root / original).is_file())
        body["expectedUpdatedAt"] = response["item"]["updatedAt"]
        reused, status = self.save_via_handler(body)
        self.assertEqual(status, 200)
        self.assertEqual(stored_name(self.conn, "a"), original)
        self.assertEqual(reused["item"]["paperAttachment"], response["item"]["paperAttachment"])
        (self.root / original).unlink()
        body["expectedUpdatedAt"] = reused["item"]["updatedAt"]
        _, status = self.save_via_handler(body)
        self.assertEqual(status, 200)
        self.assertEqual(stored_name(self.conn, "a"), original)

    def test_removal_commits_metadata_and_audit_before_unlinking_and_keeps_pinned_exports(self):
        self.save("a", [("evidence.pdf", pdf())])
        sheet = get_quantity_sheet(self.conn, "a")
        original = self.root / stored_name(self.conn, "a")
        rows = attachment_rows_for_scopes(self.conn, [("2026-11", "张三")])
        staging = paper.pin_paper_zip_attachments(rows)
        self.addCleanup(staging.cleanup)
        expected = original.read_bytes()
        body = {"sheet": sheet, "removePaperAttachment": True, "expectedUpdatedAt": sheet["updatedAt"]}

        def fail_late(conn, *_):
            self.assertIsNone(stored_name(conn, "a"))
            self.assertTrue(original.is_file())
            raise StaleWriteError("save failed")

        _, status = self.save_via_handler(body, invalidate=fail_late)
        self.assertEqual(status, 409)
        self.assertEqual(stored_name(self.conn, "a"), original.name)
        self.assertEqual(original.read_bytes(), expected)
        self.assertEqual(get_quantity_sheet(self.conn, "a")["updatedAt"], sheet["updatedAt"])
        action = "quantity_sheet.paper_attachment_deleted"
        self.assertEqual(
            self.conn.execute("SELECT COUNT(*) FROM audit_events WHERE action = ?", (action,)).fetchone()[0], 0
        )

        response, status = self.save_via_handler(body)
        self.assertEqual(status, 200)
        self.assertIsNone(response["item"]["paperAttachment"])
        self.assertNotEqual(response["item"]["updatedAt"], sheet["updatedAt"])
        self.assertFalse(original.exists())
        self.assertEqual(attachment_rows_for_scopes(self.conn, [("2026-11", "张三")]), [])
        with paper.open_paper_attachment(rows[0], attachment_directory=Path(staging.name)) as pinned:
            self.assertEqual(pinned.read(), expected)
        self.assertEqual(
            self.conn.execute("SELECT COUNT(*) FROM audit_events WHERE action = ?", (action,)).fetchone()[0], 1
        )

    def test_removal_guards_legacy_omission_stale_versions_conflicting_uploads_and_frozen_sheets(self):
        self.save("a", [("evidence.pdf", pdf())])
        original = stored_name(self.conn, "a")
        sheet = get_quantity_sheet(self.conn, "a")

        # Saving without an attachment change remains compatible with older clients.
        response, status = self.save_via_handler({"sheet": sheet})
        self.assertEqual(status, 200)
        self.assertEqual(stored_name(self.conn, "a"), original)
        current = response["item"]
        body = {"sheet": current, "removePaperAttachment": True}
        for version, status in (({}, 409), ({"expectedUpdatedAt": sheet["updatedAt"]}, 409)):
            with self.subTest(version=version):
                self.assertEqual(self.save_via_handler({**body, **version})[1], status)
        body["expectedUpdatedAt"] = current["updatedAt"]
        self.assertEqual(self.save_via_handler(body, files=[("new.pdf", pdf())])[1], 400)

        with self.conn:
            generate_billing_statement_by_pi(
                self.conn,
                {"pi": "张三", "month": "2026-11", "sourceType": "quantity_sheet", "persist": True, "initiate": True},
                ACTOR,
            )
        self.assertEqual(self.save_via_handler(body)[1], 409)
        self.assertEqual(stored_name(self.conn, "a"), original)
        self.assertEqual([path.name for path in self.root.iterdir()], [original])
