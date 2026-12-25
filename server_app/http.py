import gzip
import json
import shutil
import time
import unicodedata
from http import HTTPStatus
from urllib.parse import quote, urlparse

from server_app.performance import measure_stage, record_stage
from server_app.web.origin import cors_response_origin


def add_default_headers(handler):
    path = urlparse(handler.path).path
    if not path.startswith("/api/"):
        if path.startswith("/assets/"):
            handler.send_header("Cache-Control", "public, max-age=31536000, immutable")
        else:
            handler.send_header("Cache-Control", "no-cache")
    started_at = getattr(handler, "_request_started_at", None)
    if started_at is not None:
        handler.send_header("Server-Timing", f"app;dur={(time.perf_counter() - started_at) * 1000:.1f}")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("X-Frame-Options", "DENY")
    handler.send_header("Referrer-Policy", "same-origin")
    handler.send_header("X-Request-ID", getattr(handler, "_request_id", ""))
    if origin := cors_response_origin(handler.headers):
        handler.send_header("Access-Control-Allow-Origin", origin)
        handler.send_header("Access-Control-Allow-Credentials", "true")
        handler.send_header("Vary", "Origin")


def send_json(handler, payload, status=HTTPStatus.OK, extra_headers=None):
    started = time.perf_counter()
    body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
    record_stage("response.encode", (time.perf_counter() - started) * 1000, size_bytes=len(body))
    accepts_gzip = "gzip" in handler.headers.get("Accept-Encoding", "").lower()
    compressed = accepts_gzip and len(body) >= 1024
    if compressed:
        started = time.perf_counter()
        body = gzip.compress(body, compresslevel=5)
        record_stage("response.compress", (time.perf_counter() - started) * 1000, size_bytes=len(body))
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Vary", "Accept-Encoding")
    if compressed:
        handler.send_header("Content-Encoding", "gzip")
    for name, value in (extra_headers or {}).items():
        handler.send_header(name, value)
    handler.end_headers()
    handler.wfile.write(body)


def send_download(handler, body, filename, content_type, status=HTTPStatus.OK):
    """Return a private attachment with a standards-compliant UTF-8 filename."""
    _send_download_headers(handler, len(body), filename, content_type, status)
    with measure_stage("document.send"):
        handler.wfile.write(body)


def send_file_download(handler, source, filename, content_type):
    size = source.seek(0, 2)
    source.seek(0)
    _send_download_headers(handler, size, filename, content_type, HTTPStatus.OK)
    with measure_stage("document.send"):
        shutil.copyfileobj(source, handler.wfile)


def file_content_disposition(filename, *, inline=False):
    # Filenames may originate in multipart metadata. Keep header controls out of
    # both parameters and bound the encoded header even for hostile input.
    safe_filename = "".join(
        char for char in str(filename or "download") if char != '"' and not unicodedata.category(char).startswith("C")
    )
    safe_filename = safe_filename.encode("utf-8")[:240].decode("utf-8", "ignore") or "download"
    ascii_filename = safe_filename.encode("ascii", "ignore").decode("ascii").replace("\\", "").strip()
    extension = "." + ascii_filename.rsplit(".", 1)[1] if "." in ascii_filename else ""
    if not any(character.isalnum() for character in ascii_filename):
        ascii_filename = f"CageLedger-download{extension}"
    disposition = "inline" if inline else "attachment"
    return f"{disposition}; filename=\"{ascii_filename}\"; filename*=UTF-8''{quote(safe_filename, safe='')}"


def _send_download_headers(handler, size, filename, content_type, status):
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(size))
    handler.send_header("Content-Disposition", file_content_disposition(filename))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
