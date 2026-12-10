"""Compose paper attachments and keep the downloadable PDF with its source sheet."""

import logging
import os
import re
import shutil
import stat
import struct
import subprocess
import tempfile
import unicodedata
import zipfile
from contextlib import contextmanager
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from PIL import Image, ImageOps
from pillow_heif import get_file_mimetype, open_heif

from server_app.config import DATA_ROOT
from server_app.domains.workflow.constants import QUANTITY_SOURCE_TYPES as QUANTITY_SOURCE_TYPES
from server_app.repositories.quantity_paper_attachments import attachment_rows_for_scopes, attachment_rows_for_sheets

PAPER_ATTACHMENT_ROOT = DATA_ROOT / "files" / "quantity-sheets"
MAX_PAPER_FILES = 20
MAX_PAPER_UPLOAD_BYTES = 30 * 1024 * 1024
MAX_PAPER_PDF_BYTES = 64 * 1024 * 1024
MAX_PHOTO_PIXELS = 32_000_000
_STORED_NAME = re.compile(r"[0-9a-f]{32}\.pdf")
_INVALID_FILENAME = re.compile(r'[<>:"/\\|?*]')
_HEIF_MIME_TYPES = {"image/heic", "image/heif"}
_HEIF_SEQUENCE_MIME_TYPES = {"image/heic-sequence", "image/heif-sequence"}
_PHOTO_TYPES_LABEL = "JPEG、PNG、WebP、HEIC 或 HEIF"
_STATIC_PHOTO_REQUIRED = "每个照片文件须包含一张静态图片"
_LOG = logging.getLogger(__name__)


class PaperAttachmentUnavailable(RuntimeError):
    pass


@dataclass
class PreparedPaperAttachment:
    stored_name: str
    previous_name: str | None = None


def _photo_format(content):
    if content.startswith(b"\xff\xd8\xff"):
        return "JPEG"
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "PNG"
    if content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return "WEBP"
    if content[4:8] == b"ftyp":
        mimetype = get_file_mimetype(content)
        if mimetype in _HEIF_SEQUENCE_MIME_TYPES:
            raise ValueError(_STATIC_PHOTO_REQUIRED)
        if mimetype in _HEIF_MIME_TYPES:
            if _heif_contains_movie(content):
                raise ValueError(_STATIC_PHOTO_REQUIRED)
            return "HEIF"
    raise ValueError(f"纸质附件仅支持 PDF、{_PHOTO_TYPES_LABEL}")


def _heif_contains_movie(content):
    # HEIF may carry a poster image alongside timed tracks. Pillow-HEIF enumerates image items only.
    offset = 0
    while len(content) - offset >= 8:
        size, box = struct.unpack_from(">I4s", content, offset)
        if box == b"moov":
            return True
        header_size = 8
        if size == 1 and len(content) - offset >= 16:
            size = struct.unpack_from(">Q", content, offset + 8)[0]
            header_size = 16
        if not header_size <= size <= len(content) - offset:
            break
        offset += size
    return False


def _check_photo_size(size):
    width, height = size
    if width * height > MAX_PHOTO_PIXELS:
        raise ValueError("单张照片不能超过 3200 万像素")


@contextmanager
def _open_photo(content):
    format_name = _photo_format(content)
    if format_name == "HEIF":
        try:
            photo = open_heif(content)
        except (OSError, ValueError, SyntaxError, RuntimeError, EOFError) as exc:
            raise ValueError(f"照片无法读取，请上传有效的 {_PHOTO_TYPES_LABEL} 文件") from exc
        if len(photo) != 1:
            raise ValueError(_STATIC_PHOTO_REQUIRED)
        _check_photo_size(photo.size)
        try:
            image = photo.to_pillow()
        except (OSError, ValueError, SyntaxError, RuntimeError, EOFError) as exc:
            raise ValueError(f"照片无法读取，请上传有效的 {_PHOTO_TYPES_LABEL} 文件") from exc
        with image:
            yield image
        return

    with Image.open(BytesIO(content), formats=[format_name]) as image:
        _check_photo_size(image.size)
        if getattr(image, "n_frames", 1) != 1:
            raise ValueError(_STATIC_PHOTO_REQUIRED)
        yield image


def _photo_pdf(content, target):
    try:
        with _open_photo(content) as image:
            with ImageOps.exif_transpose(image) as page:
                if "A" in page.getbands() or "transparency" in page.info:
                    with page.convert("RGBA") as rgba, Image.new("RGB", page.size, "white") as flattened:
                        flattened.paste(rgba, mask=rgba.getchannel("A"))
                        flattened.save(target, "PDF", resolution=150, quality=90)
                else:
                    with page.convert("RGB") as rgb:
                        rgb.save(target, "PDF", resolution=150, quality=90)
    except Image.DecompressionBombError as exc:
        raise ValueError("单张照片不能超过 3200 万像素") from exc
    except (OSError, SyntaxError, RuntimeError, EOFError) as exc:
        raise ValueError(f"照片无法读取，请上传有效的 {_PHOTO_TYPES_LABEL} 文件") from exc


def _compose_pdf(files, directory):
    if len(files) > MAX_PAPER_FILES or sum(len(content) for _, content in files) > MAX_PAPER_UPLOAD_BYTES:
        raise ValueError("每张统计表最多上传 20 个文件，合计不能超过 30 MiB")
    inputs = []
    for index, (_, content) in enumerate(files):
        path = directory / f"{index}.pdf"
        if content.startswith(b"%PDF-"):
            path.write_bytes(content)
        else:
            _photo_pdf(content, path)
        inputs.append(path)
    output = directory / "combined.pdf"
    try:
        subprocess.run(
            ["pdfunite", *inputs, output],
            check=True,
            capture_output=False,
            stderr=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            timeout=30,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired) as exc:
        raise PaperAttachmentUnavailable("暂时无法合成纸质附件，请稍后重试") from exc
    except subprocess.CalledProcessError as exc:
        raise ValueError("无法合成附件，请检查 PDF 是否损坏、加密或没有页面") from exc
    if not output.is_file() or output.stat().st_size > MAX_PAPER_PDF_BYTES:
        raise ValueError("合成的 PDF 无效或超过 64 MiB，请缩小附件后重试")
    return output


def _stored_path(name):
    if not _STORED_NAME.fullmatch(name or ""):
        raise PaperAttachmentUnavailable("纸质附件存储记录无效")
    return PAPER_ATTACHMENT_ROOT / name


def discard_paper_attachment(name):
    if name:
        try:
            _stored_path(name).unlink(missing_ok=True)
        except (OSError, PaperAttachmentUnavailable):
            _LOG.warning("Unable to remove an unreferenced quantity-sheet paper attachment", exc_info=True)


@contextmanager
def prepare_paper_attachment(files):
    if not files:
        yield None
        return
    prepared = PreparedPaperAttachment(f"{uuid4().hex}.pdf")
    try:
        PAPER_ATTACHMENT_ROOT.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=PAPER_ATTACHMENT_ROOT) as staging:
            pdf = _compose_pdf(files, Path(staging))
            pdf.chmod(0o600)
            os.replace(pdf, _stored_path(prepared.stored_name))
    except OSError as exc:
        discard_paper_attachment(prepared.stored_name)
        raise PaperAttachmentUnavailable("纸质附件保存失败，请稍后重试") from exc
    try:
        yield prepared
    except BaseException:
        discard_paper_attachment(prepared.stored_name)
        raise
    else:
        discard_paper_attachment(prepared.previous_name)


def pin_paper_zip_attachments(rows):
    """Retain the authorized file versions without copying data or keeping files open."""
    names = {row["stored_name"] for row in rows}
    if not names:
        return None
    staging = None
    try:
        staging = tempfile.TemporaryDirectory(
            prefix=".paper-export-", dir=PAPER_ATTACHMENT_ROOT, ignore_cleanup_errors=True
        )
        for name in names:
            original = _stored_path(name)
            pinned = Path(staging.name) / original.name
            os.link(original, pinned, follow_symlinks=False)
            if not stat.S_ISREG(pinned.lstat().st_mode):
                raise PaperAttachmentUnavailable("纸质附件文件暂时不可读取")
        return staging
    except BaseException as exc:
        if staging is not None:
            staging.cleanup()
        if isinstance(exc, OSError):
            raise PaperAttachmentUnavailable("纸质附件已更新或暂时无法读取，请刷新后重新下载") from exc
        raise


def open_paper_attachment(row, *, attachment_directory=None):
    try:
        original = _stored_path(row["stored_name"])
        path = original if attachment_directory is None else attachment_directory / original.name
        return path.open("rb")
    except OSError as exc:
        raise PaperAttachmentUnavailable("纸质附件文件暂时不可读取") from exc


def archive_filename_stem(text):
    clean = "".join(char for char in text if not unicodedata.category(char).startswith("C"))
    clean = _INVALID_FILENAME.sub("_", clean)
    return clean.encode("utf-8")[:220].decode("utf-8", "ignore").strip(" .")


def _month_label(month):
    year, separator, number = month.partition("-")
    return f"{year}年{number}月" if separator else month


def _paper_filename(row):
    pi = f"{row['pi']}课题组 " if row["pi"] else ""
    manager = f" {row['room_manager']}" if row["room_manager"] else ""
    name = f"{pi}{row['iacuc']}-数量统计表（{_month_label(row['month'])}）{row['room_name'] or ''}{manager}"
    return f"{archive_filename_stem(name)}.pdf"


def paper_metadata(row):
    return {"sheetId": row["id"], "fileName": _paper_filename(row)}


def paper_metadata_by_scope(conn, scopes):
    result = {}
    for row in attachment_rows_for_scopes(conn, scopes):
        result.setdefault((row["month"], row["pi"]), []).append(paper_metadata(row))
    return result


def workflow_paper_metadata(conn, workflow, statement):
    if workflow.get("sourceType") not in QUANTITY_SOURCE_TYPES:
        return []
    return [paper_metadata(row) for row in statement_paper_attachment_rows(conn, statement, workflow)]


def statement_paper_attachment_rows(conn, statement, scope_fallback):
    ids = statement.get("sourceIds")
    ids = [item for item in ids if isinstance(item, str) and item] if isinstance(ids, list) else []
    if not ids and statement.get("sourceId"):
        ids = [statement["sourceId"]]
    if ids:
        return attachment_rows_for_sheets(conn, ids)
    iacucs = statement.get("iacucs") or scope_fallback.get("iacucs") or [scope_fallback.get("iacuc")]
    scope = (statement.get("month") or scope_fallback.get("month"), statement.get("pi") or scope_fallback.get("pi"))
    return [row for row in attachment_rows_for_scopes(conn, [scope]) if row["iacuc"] in iacucs]


def _unique_archive_name(stem, extension, used):
    name = f"{stem}{extension}"
    suffix = 2
    while unicodedata.normalize("NFC", name).casefold() in used:
        name = f"{stem} ({suffix}){extension}"
        suffix += 1
    used.add(unicodedata.normalize("NFC", name).casefold())
    return name


def _pi_folder_name(pi):
    name = archive_filename_stem(pi or "未填写项目负责人") or "未填写项目负责人"
    if re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])", name.split(".", 1)[0], re.IGNORECASE):
        return f"_{name}"
    return name


class _PaperZip:
    def __init__(self, archive, *, grouped, attachment_directory):
        self.archive = archive
        self.grouped = grouped
        self.attachment_directory = attachment_directory
        self.folders = {}
        self.used_folders = set()
        self.used_files = set()

    def _member(self, pi, stem, extension):
        if self.grouped:
            if pi not in self.folders:
                self.folders[pi] = _unique_archive_name(_pi_folder_name(pi), "", self.used_folders)
            stem = f"{self.folders[pi]}/{stem}"
        return _unique_archive_name(stem, extension, self.used_files)

    def add_attachment(self, row, *, pi=None):
        pi = row["pi"] if pi is None else pi
        with open_paper_attachment(row, attachment_directory=self.attachment_directory) as source:
            self.add_file(source, _paper_filename(row), pi=pi)

    def add_file(self, source, filename, *, pi=""):
        stem, extension = os.path.splitext(filename)
        stem = archive_filename_stem(stem) or "附件"
        extension = archive_filename_stem(extension)
        with self.archive.open(self._member(pi, stem, f".{extension}" if extension else ""), "w") as member:
            shutil.copyfileobj(source, member)

    def add_summary(self, pi, filename, content):
        filename = "".join(char for char in filename if not unicodedata.category(char).startswith("C"))
        self.archive.writestr(self._member(pi, filename.removesuffix(".pdf"), ".pdf"), content)


@contextmanager
def open_paper_zip(output, *, grouped, attachment_directory=None):
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
        yield _PaperZip(archive, grouped=grouped, attachment_directory=attachment_directory)


def write_paper_zip(rows, output):
    with open_paper_zip(output, grouped=False) as archive:
        for row in rows:
            archive.add_attachment(row)


def paper_zip_filename(month, pi):
    return f"{archive_filename_stem(f'{pi}课题组-数量统计表（{_month_label(month)}）')}.zip"
