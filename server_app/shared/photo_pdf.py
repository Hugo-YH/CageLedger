"""Render static photos and combine attachment pages in upload order."""

import struct
import subprocess
from contextlib import contextmanager
from io import BytesIO

from PIL import Image, ImageOps
from pillow_heif import get_file_mimetype, open_heif

MAX_PHOTO_PIXELS = 32_000_000
MAX_ATTACHMENT_FILES = 20
MAX_ATTACHMENT_UPLOAD_BYTES = 30 * 1024 * 1024
MAX_ATTACHMENT_PDF_BYTES = 64 * 1024 * 1024
_HEIF_MIME_TYPES = {"image/heic", "image/heif"}
_HEIF_SEQUENCE_MIME_TYPES = {"image/heic-sequence", "image/heif-sequence"}
_PHOTO_TYPES_LABEL = "JPEG、PNG、WebP、HEIC 或 HEIF"
_STATIC_PHOTO_REQUIRED = "每个照片文件须包含一张静态图片"


class PdfMergeUnavailable(RuntimeError):
    pass


class UnsupportedPhotoFormat(ValueError):
    pass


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
    raise UnsupportedPhotoFormat(f"照片无法读取，请上传有效的 {_PHOTO_TYPES_LABEL} 文件")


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

    with Image.open(BytesIO(content), formats=(format_name,)) as image:
        _check_photo_size(image.size)
        if getattr(image, "n_frames", 1) != 1:
            raise ValueError(_STATIC_PHOTO_REQUIRED)
        yield image


def write_photo_pdf(content, target):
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


def compose_attachment_pdf(files, directory, *, allow_pdf):
    """Stage one file at a time so a photo batch never holds all decoded pages in memory."""
    inputs = []
    for index, (_, content) in enumerate(files):
        path = directory / f"{index}.pdf"
        if allow_pdf and content.startswith(b"%PDF-"):
            path.write_bytes(content)
        else:
            write_photo_pdf(content, path)
        inputs.append(path)
    output = directory / "combined.pdf"
    try:
        subprocess.run(
            ["pdfunite", *inputs, output],
            check=True,
            stderr=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise PdfMergeUnavailable("暂时无法合成附件，请稍后重试") from exc
    except subprocess.CalledProcessError as exc:
        raise ValueError("无法合成附件，请检查 PDF 是否损坏、加密或没有页面") from exc
    if not output.is_file() or not 0 < output.stat().st_size <= MAX_ATTACHMENT_PDF_BYTES:
        raise ValueError("合成的 PDF 无效或超过 64 MiB，请缩小附件后重试")
    return output
