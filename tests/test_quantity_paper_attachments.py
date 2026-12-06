import sqlite3
import tempfile
import unittest
import zipfile
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from PIL import Image
from pypdf import PdfReader, PdfWriter

from server_app.domains.quantity import application as quantity
from server_app.domains.quantity import paper_attachments as paper
from server_app.legacy import initialize_schema
from server_app.repositories.quantity_paper_attachments import attachment_rows_for_scopes, stored_name
from server_app.shared.concurrency import StaleWriteError

ACTOR = {"id": "paper-admin", "username": "admin", "displayName": "登记员", "role": "admin"}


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

    def test_invalid_input_and_rolled_back_save_leave_existing_attachment_intact(self):
        self.save("a", [("original.pdf", pdf())])
        original = stored_name(self.conn, "a")
        with self.assertRaisesRegex(ValueError, "PDF、JPEG 或 PNG"):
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
