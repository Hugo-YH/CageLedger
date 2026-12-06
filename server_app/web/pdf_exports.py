import hashlib
import json
import logging
from http import HTTPStatus
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from server_app.domains.billing.frozen import frozen_statement
from server_app.http import send_file_download
from server_app.pdf import (
    billing_statement_filename,
    build_pdf_zip,
    quantity_sheet_filename,
    render_billing_statement_pdf,
    render_quantity_sheet_pdf,
)
from server_app.pdf.cache import PDF_PRIORITY_WARM, PdfQueueFull, pdf_export_cache
from server_app.pdf.cache_work import SourcedPdf
from server_app.pdf.renderer import PDF_RENDER_PRIORITY_WARM
from server_app.runtime_logging import emit_event
from server_app.web.paper_attachment_exports import enqueue_quantity_paper_zip, enqueue_settlement_paper_zip

PDF_CACHE_ACTOR = {"id": "system-pdf-cache", "role": "admin", "displayName": "系统 PDF 缓存"}


def quantity_sheet_pdf_route(path, unquote):
    prefix = "/api/quantity-sheets/"
    suffix = "/pdf"
    if not path.startswith(prefix) or not path.endswith(suffix):
        return None
    sheet_id = unquote(path[len(prefix) : -len(suffix)])
    return None if "/" in sheet_id or not sheet_id else sheet_id


def pdf_export_job_route(path):
    prefix = "/api/pdf-export-jobs/"
    suffix = "/download"
    if not path.startswith(prefix):
        return None, False
    value = path[len(prefix) :]
    if value.endswith(suffix):
        return value[: -len(suffix)], True
    return value, False


PDF_RENDER_VERSION = "2026-08-06-settlement-layout-and-notes"


def _render_code_fingerprint(root=None) -> str:
    """Include the split document modules and calculation rules in cache identity."""
    root = root or Path(__file__).resolve().parent.parent
    sources = {"web/pdf_exports.py": Path(__file__).resolve()}
    for folder in ("pdf", "domains/billing", "domains/quantity", "shared"):
        for path in (root / folder).rglob("*"):
            if path.is_file() and path.suffix in {".py", ".mjs"}:
                sources[path.relative_to(root).as_posix()] = path
    digest = hashlib.sha256()
    for label, path in sorted(sources.items()):
        digest.update(label.encode("utf-8"))
        try:
            digest.update(path.read_bytes())
        except OSError:
            pass
    return digest.hexdigest()[:12]


PDF_RENDER_CODE_FINGERPRINT = _render_code_fingerprint()


def quantity_pdf_cache_key(sheet):
    # A request can read its sheet before another writer invalidates the cache.
    # Content identity keeps that older snapshot from repopulating the new PDF,
    # even if rendering starts only after the invalidation has completed.
    digest = hashlib.sha256(json.dumps(sheet, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return f"quantity-sheet:{PDF_RENDER_VERSION}:{PDF_RENDER_CODE_FINGERPRINT}:{sheet.get('id', '')}:{digest}"


def billing_pdf_cache_key(month, pi, source_type="quantity_sheet"):
    return f"billing-statement:{PDF_RENDER_VERSION}:{PDF_RENDER_CODE_FINGERPRINT}:{source_type}:{month}:{pi}"


def invalidate_pdf_cache_for_sheets(sheets):
    keys = []
    for sheet in sheets:
        if not sheet:
            continue
        sheet_id = str(sheet.get("id") or "")
        if sheet_id:
            keys.append(quantity_pdf_cache_key(sheet))
        month = str(sheet.get("month") or "")
        pi = str(sheet.get("pi") or "")
        if month and pi:
            keys.append(billing_pdf_cache_key(month, pi))
    pdf_export_cache.invalidate(keys)


def invalidate_all_pdf_cache():
    pdf_export_cache.invalidate_all()


def schedule_pdf_cache_refresh(sheets, *, connect_db, generate_statement, billing_scopes=()):
    """Warm only documents affected by a quantity-sheet write."""
    unique_sheets = {str(sheet.get("id")): sheet for sheet in sheets if sheet and sheet.get("id")}
    for sheet in unique_sheets.values():
        try:
            _enqueue_quantity_pdf(sheet, PDF_CACHE_ACTOR["id"], priority=PDF_PRIORITY_WARM)
        except PdfQueueFull:
            emit_event("pdf_warmup_deferred", rate_limit=True)
            return
        except Exception as exc:
            emit_event("pdf_warmup_failed", level=logging.WARNING, error=exc, rate_limit=True)
            return
    billing_scopes = set(billing_scopes) | {
        (str(sheet.get("month") or ""), str(sheet.get("pi") or ""))
        for sheet in unique_sheets.values()
        if sheet.get("month") and sheet.get("pi")
    }
    for month, pi in billing_scopes:
        try:
            _enqueue_billing_pdf(
                month,
                pi,
                PDF_CACHE_ACTOR["id"],
                connect_db=connect_db,
                generate_statement=generate_statement,
                actor=PDF_CACHE_ACTOR,
                priority=PDF_PRIORITY_WARM,
            )
        except PdfQueueFull:
            emit_event("pdf_warmup_deferred", rate_limit=True)
            return
        except Exception as exc:
            emit_event("pdf_warmup_failed", level=logging.WARNING, error=exc, rate_limit=True)
            return


def download_quantity_sheet_pdf(handler, sheet_id, *, connect_db, get_quantity_sheet, validate_permission):
    user = handler.require_user()
    if not user:
        return
    try:
        with connect_db() as conn:
            sheet = get_quantity_sheet(conn, sheet_id)
            validate_permission(user, sheet)
        body = _render_quantity_pdf(sheet)
        handler.send_download(body, quantity_sheet_filename(sheet), "application/pdf")
    except LookupError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
    except RuntimeError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.SERVICE_UNAVAILABLE)


def download_billing_statement_pdf(
    handler, *, connect_db, list_quantity_sheets_by_month_pi, validate_permission, generate_statement, clean_text
):
    user = handler.require_user()
    if not user:
        return
    query = parse_qs(urlparse(handler.path).query)
    payload = statement_payload(
        {
            "month": clean_text(query.get("month", [""])[0]),
            "pi": clean_text(query.get("pi", [""])[0]),
            "sourceType": clean_text(query.get("sourceType", ["quantity_sheet"])[0]) or "quantity_sheet",
        }
    )
    try:
        with connect_db() as conn:
            frozen = frozen_statement(conn, payload["month"], payload["pi"], _workflow_source(payload))
            if payload["sourceType"] == "pi_merged_technical_service":
                from server_app.domains.technical_services.settlement import preview

                preview(conn, user, payload)
                sheets = []
            else:
                sheets = (
                    [frozen[0]] if frozen else list_quantity_sheets_by_month_pi(conn, payload["month"], payload["pi"])
                )
            if not sheets and payload["sourceType"] != "pi_merged_technical_service":
                raise ValueError("未找到该 PI 在结算月份内的数量统计表")
            for sheet in sheets:
                validate_permission(user, sheet)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
        return
    except ValueError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
        return
    _write_billing_statement_pdf(handler, payload, user, connect_db, generate_statement)


def start_pdf_export(
    handler,
    *,
    connect_db,
    get_quantity_sheet,
    list_quantity_sheets_by_month_pi,
    validate_permission,
    generate_statement,
    clean_text,
):
    user = handler.require_user()
    if not user:
        return
    try:
        body = handler.read_json_body()
        _start_pdf_export_from_body(
            handler,
            body,
            user,
            connect_db=connect_db,
            get_quantity_sheet=get_quantity_sheet,
            list_quantity_sheets_by_month_pi=list_quantity_sheets_by_month_pi,
            validate_permission=validate_permission,
            generate_statement=generate_statement,
            clean_text=clean_text,
        )
    except LookupError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
    except ValueError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)


def _start_pdf_export_from_body(
    handler,
    body,
    user,
    *,
    connect_db,
    get_quantity_sheet,
    list_quantity_sheets_by_month_pi,
    validate_permission,
    generate_statement,
    clean_text,
):
    try:
        kind = clean_text(body.get("kind"))
        if kind == "quantity_sheet":
            job = _start_quantity_export(
                body.get("ids"), user, connect_db, get_quantity_sheet, validate_permission, clean_text
            )
        elif kind == "billing_statement":
            job = _start_billing_export(
                body.get("items"),
                user,
                connect_db,
                list_quantity_sheets_by_month_pi,
                validate_permission,
                generate_statement,
                clean_text,
            )
        elif kind == "quantity_paper_attachments":
            job = enqueue_quantity_paper_zip(
                body.get("ids"),
                user,
                connect_db=connect_db,
                get_quantity_sheet=get_quantity_sheet,
                validate_permission=validate_permission,
            )
        elif kind == "settlement_paper_attachments":
            job = enqueue_settlement_paper_zip(
                body.get("items"),
                user,
                connect_db=connect_db,
                generate_statement=generate_statement,
                validate_permission=validate_permission,
                render_summary=_render_billing_summary_pdf,
            )
        else:
            raise ValueError("PDF 导出类型无效")
        status = HTTPStatus.OK if job.status == "ready" else HTTPStatus.ACCEPTED
        handler.send_json(pdf_export_cache.job_payload(job), status)
    except LookupError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
    except ValueError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    except PdfQueueFull as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.SERVICE_UNAVAILABLE)


def read_pdf_export_job(handler, job_id):
    user = handler.require_user()
    if not user:
        return
    try:
        handler.send_json(pdf_export_cache.job_payload(pdf_export_cache.get_job(job_id, user)))
    except LookupError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)


def download_pdf_export_job(handler, job_id):
    user = handler.require_user()
    if not user:
        return
    try:
        job = pdf_export_cache.get_job(job_id, user)
        with pdf_export_cache.open_job(job) as stream:
            send_file_download(handler, stream, job.filename, job.content_type)
    except LookupError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
    except ValueError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.CONFLICT)


def export_quantity_sheet_pdfs(handler, **kwargs):
    """Compatibility endpoint for earlier clients."""
    user = handler.require_user()
    if not user:
        return
    try:
        body = handler.read_json_body()
        sheets = _read_quantity_sheets(
            body.get("ids"),
            user,
            kwargs["connect_db"],
            kwargs["get_quantity_sheet"],
            kwargs["validate_permission"],
            kwargs["clean_text"],
        )
        files = [(quantity_sheet_filename(sheet), _render_quantity_pdf(sheet)) for sheet in sheets]
        if len(files) == 1:
            handler.send_download(files[0][1], files[0][0], "application/pdf")
            return
        handler.send_download(build_pdf_zip(files), "实验动物数量统计表 批量导出.zip", "application/zip")
    except LookupError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
    except ValueError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    except RuntimeError:
        handler.send_json({"error": "PDF 服务暂时不可用，请稍后重试"}, HTTPStatus.SERVICE_UNAVAILABLE)


def export_billing_statement_pdfs(handler, **kwargs):
    """Compatibility endpoint for earlier clients."""
    user = handler.require_user()
    if not user:
        return
    try:
        body = handler.read_json_body()
        items = _read_billing_items(
            body.get("items"),
            user,
            kwargs["connect_db"],
            kwargs["list_quantity_sheets_by_month_pi"],
            kwargs["validate_permission"],
            kwargs["clean_text"],
        )
        files = [
            (
                billing_statement_filename(payload),
                _render_billing_pdf(
                    payload,
                    connect_db=kwargs["connect_db"],
                    generate_statement=kwargs["generate_statement"],
                    actor=user,
                ),
            )
            for payload in items
        ]
        if len(files) == 1:
            handler.send_download(files[0][1], files[0][0], "application/pdf")
            return
        handler.send_download(build_pdf_zip(files), "项目负责人结算汇总表 批量导出.zip", "application/zip")
    except LookupError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
    except ValueError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    except RuntimeError:
        handler.send_json({"error": "PDF 服务暂时不可用，请稍后重试"}, HTTPStatus.SERVICE_UNAVAILABLE)


def _start_quantity_export(sheet_ids, user, connect_db, get_quantity_sheet, validate_permission, clean_text):
    sheets = _read_quantity_sheets(sheet_ids, user, connect_db, get_quantity_sheet, validate_permission, clean_text)
    if len(sheets) == 1:
        return _enqueue_quantity_pdf(sheets[0], user["id"])

    def render(progress):
        files = []
        for index, sheet in enumerate(sheets, start=1):
            files.append((quantity_sheet_filename(sheet), _render_quantity_pdf(sheet)))
            progress(index)
        return build_pdf_zip(files)

    return pdf_export_cache.enqueue_batch(
        owner_id=user["id"], filename="实验动物数量统计表 批量导出.zip", total=len(sheets), render=render
    )


def _start_billing_export(
    requested,
    user,
    connect_db,
    list_quantity_sheets_by_month_pi,
    validate_permission,
    generate_statement,
    clean_text,
):
    items = _read_billing_items(
        requested, user, connect_db, list_quantity_sheets_by_month_pi, validate_permission, clean_text
    )
    if len(items) == 1:
        payload = items[0]
        return _enqueue_billing_pdf(
            payload["month"],
            payload["pi"],
            user["id"],
            connect_db=connect_db,
            generate_statement=generate_statement,
            actor=user,
        )

    with connect_db() as conn:
        documents = [
            frozen_statement(conn, payload["month"], payload["pi"], _workflow_source(payload)) for payload in items
        ]

    def render(progress):
        files = []
        for index, (payload, frozen) in enumerate(zip(items, documents, strict=True), start=1):
            files.append(
                (
                    billing_statement_filename(payload),
                    _render_billing_pdf(
                        payload, connect_db=connect_db, generate_statement=generate_statement, actor=user, frozen=frozen
                    ),
                )
            )
            progress(index)
        return build_pdf_zip(files)

    return pdf_export_cache.enqueue_batch(
        owner_id=user["id"], filename="项目负责人结算汇总表 批量导出.zip", total=len(items), render=render
    )


def _read_quantity_sheets(sheet_ids, user, connect_db, get_quantity_sheet, validate_permission, clean_text):
    if not isinstance(sheet_ids, list) or not sheet_ids:
        raise ValueError("请选择至少一张数量统计表")
    if len(sheet_ids) > 100:
        raise ValueError("单次最多导出 100 张数量统计表")
    with connect_db() as conn:
        sheets = []
        for sheet_id in sheet_ids:
            sheet = get_quantity_sheet(conn, clean_text(sheet_id))
            validate_permission(user, sheet)
            sheets.append(sheet)
    return sheets


def _read_billing_items(requested, user, connect_db, list_sheets, validate_permission, clean_text):
    if not isinstance(requested, list) or not requested:
        raise ValueError("请选择至少一个项目负责人结算项")
    if len(requested) > 100:
        raise ValueError("单次最多导出 100 份结算汇总表")
    items = []
    with connect_db() as conn:
        for item in requested:
            if not isinstance(item, dict):
                raise ValueError("结算导出参数无效")
            payload = statement_payload(
                {
                    "month": clean_text(item.get("month", "")),
                    "pi": clean_text(item.get("pi", "")),
                    "sourceType": clean_text(item.get("sourceType", "quantity_sheet")) or "quantity_sheet",
                }
            )
            if payload["sourceType"] == "pi_merged_technical_service":
                from server_app.domains.technical_services.settlement import preview

                preview(conn, user, payload)
                items.append(payload)
                continue
            if payload["sourceType"] != "quantity_sheet":
                raise ValueError("当前仅支持数量统计表来源的结算导出")
            frozen = frozen_statement(conn, payload["month"], payload["pi"], _workflow_source(payload))
            sheets = [frozen[0]] if frozen else list_sheets(conn, payload["month"], payload["pi"])
            if not sheets:
                raise ValueError("未找到该 PI 在结算月份内的数量统计表")
            for sheet in sheets:
                validate_permission(user, sheet)
            items.append(payload)
    return items


def _enqueue_quantity_pdf(sheet, owner_id, *, priority=0):
    return pdf_export_cache.enqueue_artifact(
        owner_id=owner_id,
        key=quantity_pdf_cache_key(sheet),
        filename=quantity_sheet_filename(sheet),
        content_type="application/pdf",
        render=lambda: render_quantity_sheet_pdf(
            sheet, priority=PDF_RENDER_PRIORITY_WARM if priority >= PDF_PRIORITY_WARM else 0
        ),
        priority=priority,
        warm_scope=f"quantity-sheet:{sheet.get('id', '')}",
    )


def _enqueue_billing_pdf(month, pi, owner_id, *, connect_db, generate_statement, actor, priority=0):
    payload = statement_payload({"month": month, "pi": pi, "sourceType": "quantity_sheet"})
    frozen = _frozen_billing_pdf(payload, connect_db)
    render_priority = PDF_RENDER_PRIORITY_WARM if priority >= PDF_PRIORITY_WARM else 0
    return pdf_export_cache.enqueue_artifact(
        owner_id=owner_id,
        key=_frozen_pdf_cache_key(frozen) if frozen else billing_pdf_cache_key(month, pi),
        filename=billing_statement_filename(payload),
        content_type="application/pdf",
        render=(
            (lambda: render_billing_statement_pdf(*frozen, priority=render_priority))
            if frozen
            else lambda: _generate_billing_pdf(
                payload,
                connect_db=connect_db,
                generate_statement=generate_statement,
                actor=actor,
                render_priority=render_priority,
            )
        ),
        priority=priority,
        warm_scope=f"billing-statement:{payload['sourceType']}:{month}:{pi}",
    )


def _render_quantity_pdf(sheet):
    return pdf_export_cache.render_cached(quantity_pdf_cache_key(sheet), lambda: render_quantity_sheet_pdf(sheet))


def _workflow_source(payload):
    source = payload["sourceType"]
    return source if source == "pi_merged_technical_service" else f"pi_merged_{source}"


def _render_billing_pdf(payload, *, connect_db, generate_statement, actor, frozen=None):
    frozen = frozen if frozen is not None else _frozen_billing_pdf(payload, connect_db)
    if frozen:
        return _render_billing_summary_pdf(payload, frozen, frozen=True)
    if payload["sourceType"] == "pi_merged_technical_service":
        return _generate_billing_pdf(payload, connect_db=connect_db, generate_statement=generate_statement, actor=actor)
    key = billing_pdf_cache_key(payload["month"], payload["pi"], payload["sourceType"])
    return pdf_export_cache.render_cached(
        key,
        lambda: _generate_billing_pdf(
            payload, connect_db=connect_db, generate_statement=generate_statement, actor=actor
        ),
    )


def _frozen_billing_pdf(payload, connect_db):
    with connect_db() as conn:
        return frozen_statement(conn, payload["month"], payload["pi"], _workflow_source(payload))


def _frozen_pdf_cache_key(document):
    statement, _ = document
    # A withdrawn draft can reuse its version ID when explicitly regenerated.
    # Include the content so an older queued export cannot poison that cache.
    digest = hashlib.sha256(json.dumps(document, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return f"billing-version:{PDF_RENDER_VERSION}:{PDF_RENDER_CODE_FINGERPRINT}:{statement['id']}:{digest}"


def _draft_source_digest(document):
    statement, lines = document
    # Draft IDs and build time are assigned on each calculation. Keep the line
    # data, source IDs and notes so a cache hit matches the ZIP's billing inputs.
    header = {key: value for key, value in statement.items() if key not in ("id", "generatedAt")}
    details = [{key: value for key, value in line.items() if key not in ("id", "statementId")} for line in lines]
    return hashlib.sha256(json.dumps((header, details), sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _render_billing_summary_pdf(scope, document, *, frozen):
    if frozen:
        return pdf_export_cache.render_cached(
            _frozen_pdf_cache_key(document), lambda: render_billing_statement_pdf(*document)
        )
    key = billing_pdf_cache_key(scope["month"], scope["pi"], scope["sourceType"])
    cached = pdf_export_cache.read_matching_artifact(key, _draft_source_digest(document))
    if cached is not None:
        return cached
    return render_billing_statement_pdf(*document)


def _generate_billing_pdf(payload, *, connect_db, generate_statement, actor, render_priority=0):
    source_is_quantity_sheet = payload["sourceType"] == "quantity_sheet"
    with connect_db() as conn:
        if source_is_quantity_sheet:
            conn.execute("BEGIN")
        statement, lines, _ = generate_statement(conn, payload, actor)
    body = render_billing_statement_pdf(statement, lines, priority=render_priority)
    if source_is_quantity_sheet:
        return SourcedPdf(body, _draft_source_digest((statement, lines)))
    return body


def _write_billing_statement_pdf(handler, payload, user, connect_db, generate_statement):
    try:
        handler.send_download(
            _render_billing_pdf(payload, connect_db=connect_db, generate_statement=generate_statement, actor=user),
            billing_statement_filename(payload),
            "application/pdf",
        )
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
    except ValueError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
    except RuntimeError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.SERVICE_UNAVAILABLE)


def statement_payload(payload):
    return {**payload, "status": "draft", "persist": False}
