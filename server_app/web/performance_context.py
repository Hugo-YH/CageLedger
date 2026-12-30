"""Bounded HTTP labels. Never forward raw paths, headers, query parameters or identifiers."""

import re
import threading
import time

try:
    from resource import RUSAGE_THREAD, getrusage
except ImportError:  # Platform without per-thread resource accounting.
    RUSAGE_THREAD = None


_ACTIONS = {
    ("GET", "/api/iacuc-index"): "iacuc.search",
    ("GET", "/api/iacuc-index/expiry"): "iacuc.expiry",
    ("POST", "/api/iacuc-index/lookup"): "iacuc.principals",
    ("GET", "/api/quantity-sheets"): "quantity.list",
    ("GET", "/api/audit-events"): "audit.list",
    ("GET", "/api/settlement-candidates"): "settlement.candidates",
    ("POST", "/api/billing-statements/generate-by-pi"): "billing.generate",
    ("POST", "/api/infrastructure"): "infrastructure.save",
    ("PUT", "/api/infrastructure"): "infrastructure.save",
    ("POST", "/api/occupancies"): "occupancy.create",
    ("POST", "/api/intake/recognition-uploads"): "intake.upload",
    ("POST", "/api/intake/ai-parse"): "intake.recognize",
    ("POST", "/api/intake-batches/recognition-preview"): "intake.review",
    ("GET", "/api/intake-batches"): "intake.list",
    ("POST", "/api/intake-batches"): "intake.create",
    ("GET", "/api/intake-batches/summary.docx"): "intake.summary",
    ("POST", "/api/intake-batches/statistics-data"): "intake.statistics",
    ("POST", "/api/intake-batches/print-data"): "intake.print",
    ("POST", "/api/intake-batches/mark-printed"): "intake.mark_printed",
    ("POST", "/api/intake-batches/confirm-receipt"): "intake.receive_many",
    ("GET", "/api/filter-options"): "filters.list",
    ("GET", "/api/intake-batches/filter-options"): "filters.intake",
    ("GET", "/api/husbandry/purchases"): "husbandry.purchases",
    ("POST", "/api/husbandry/check"): "husbandry.check",
    ("POST", "/api/husbandry/report"): "husbandry.report",
    ("POST", "/api/husbandry/export"): "husbandry.export",
    ("POST", "/api/husbandry/isolation"): "husbandry.isolation",
    ("GET", "/api/receptions"): "reception.list",
    ("GET", "/api/receptions/filter-options"): "reception.filters",
    ("POST", "/api/receptions/preview"): "reception.preview",
    ("POST", "/api/receptions/export"): "reception.export",
}
_FLOW_ACTIONS = {"intake.upload", "intake.recognize", "iacuc.search", "intake.review"}
_LAST_REQUEST = {}
_LOCK = threading.Lock()


def api_activity(method, path):
    """Mark the first 15 s of a process-wide burst, ignoring readiness probes."""
    if not path.startswith("/api/") or method == "OPTIONS" or path == "/api/health":
        return None
    with _LOCK:
        now = time.monotonic()
        last = _LAST_REQUEST.get("_api")
        _LAST_REQUEST["_api"] = now
        if last is None or now - last >= 300:
            _LAST_REQUEST["_burst"] = now
            return "first" if last is None else "after_idle"
        return "resuming" if now - _LAST_REQUEST["_burst"] < 15 else "active"


def _item_action(method, path):
    if re.fullmatch(r"/api/occupancies/[^/]+", path):
        return {"PUT": "occupancy.update", "DELETE": "occupancy.delete"}.get(method)
    if re.fullmatch(r"/api/receptions/[^/]+/registration", path):
        return {"GET": "reception.registration", "PUT": "reception.confirm"}.get(method)
    if method == "PUT" and re.fullmatch(r"/api/intake-batches/[^/]+", path):
        return "intake.update"
    if method == "POST" and re.fullmatch(r"/api/intake-batches/[^/]+/confirm-receipt", path):
        return "intake.receive"
    return None


def request_fields(method, path, headers):
    action = _ACTIONS.get((method, path)) or _item_action(method, path)
    if not action:
        return {}
    with _LOCK:
        now = time.monotonic()
        last = _LAST_REQUEST.get(action)
        _LAST_REQUEST[action] = now
    activity = "first" if last is None else "after_idle" if now - last >= 300 else "active"
    fields = {"action": action, "activity": activity}
    # Optional, per-interaction random token. emit_event masks it with a
    # process-local secret before it reaches any log or background sink.
    flow = headers.get("X-CageLedger-Flow", "")
    if action in _FLOW_ACTIONS and re.fullmatch("[a-f0-9]{32}", flow):
        fields["flowId"] = flow
        elapsed = headers.get("X-CageLedger-Elapsed-Ms", "")
        if re.fullmatch("[0-9]{1,7}", elapsed) and int(elapsed) <= 3600000:
            fields["clientElapsedMs"] = int(elapsed)
    length = headers.get("Content-Length", "")
    if re.fullmatch("[0-9]{1,10}", length):
        fields["requestBytes"] = int(length)
    return fields


def download_format(mime):
    if mime in ("image/jpeg", "image/png", "image/webp"):
        return "image"
    return {
        "application/pdf": "pdf",
        "application/zip": "zip",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    }.get(mime, "other")


def thread_usage():
    """One OS counter read, no file access. Never substitute process-wide counters."""
    if RUSAGE_THREAD is None:
        return None
    try:
        return getrusage(RUSAGE_THREAD)
    except (OSError, ValueError):
        return None


def slow_request_usage(start):
    """Only attach deltas to an existing slow or server-error HTTP event."""
    if start is None or (end := thread_usage()) is None:
        return {}
    cpu = (end.ru_utime - start.ru_utime) + (end.ru_stime - start.ru_stime)
    return {
        "threadCpuMs": round(max(0.0, cpu) * 1000, 1),
        "threadInBlocks": max(0, end.ru_inblock - start.ru_inblock),
        "threadOutBlocks": max(0, end.ru_oublock - start.ru_oublock),
        "threadMajorFaults": max(0, end.ru_majflt - start.ru_majflt),
    }
