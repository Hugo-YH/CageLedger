"""Low-overhead in-process performance telemetry."""

from __future__ import annotations

import math
import threading
import time
from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field

_SAMPLE_LIMIT = 512
_LOCK = threading.Lock()
_STARTED_AT = time.monotonic()
_REQUEST_SAMPLES = deque(maxlen=_SAMPLE_LIMIT)
_DATABASE_SAMPLES = deque(maxlen=_SAMPLE_LIMIT)
_ADDITIONAL_STAGES = {
    "database": "connect",
    "document": "xlsx docx pdf conversion zip send",
    "asset": "metadata read compress",
    "iacuc_index": "load filter expiry principals page",
    "quantity_list": "page presentation",
    "quantity_read": "locks attachments",
    "infrastructure": "write_lock context validate staff candidates audit commit",
    "occupancy": "write_lock context validate snapshot persist audit commit",
    "intake_upload": "receive parse validate wait reserve hash store read verify",
    "intake_recognition": "originals prepare_images model normalize wait review",
    "intake_list": "count page quarantine projects",
    "intake_codes": "refresh match highest wrap",
    "intake_filter": "identifiers people dates cards other",
    "husbandry": "report check purchases export batches sheets version aggregate page",
    "reception_read": "applications count page filter_options certificates registration_detail selected preview",
    "intake_save": "prepare_images write_lock related_records audit_diff persist_batch audit_write commit",
}


@dataclass(slots=True)
class _RequestMetrics:
    stages: dict[str, float] = field(default_factory=dict)
    database_operations: int = 0
    database_ms: float = 0
    rows: int = 0
    locks: int = 0
    cache_hits: int = 0
    cache_misses: int = 0
    asset_source: str = ""


_REQUEST_METRICS: ContextVar[_RequestMetrics | None] = ContextVar("request_metrics", default=None)
SPARSE_STAGE_NAMES = frozenset(
    f"{operation}.{name}" for operation, names in _ADDITIONAL_STAGES.items() for name in names.split()
)
_STAGE_NAMES = (
    frozenset(
        {
            "cache.size",
            "cache.wait",
            "database.fetch",
            "payload.decode",
            "response.encode",
            "response.compress",
            "heavy.wait",
            "pdf.maintenance",
        }
    )
    | SPARSE_STAGE_NAMES
)
_STAGES = {}
_REQUEST_BREAKDOWN_LIMIT = 24
_REQUEST_BREAKDOWN_SAMPLE_LIMIT = 128
_REQUEST_BREAKDOWNS = {}
_COUNTERS = {
    "requests": 0,
    "slowRequests": 0,
    "cacheHits": 0,
    "cacheMisses": 0,
    "cacheExpirations": 0,
    "cacheEvictions": 0,
    "databaseOperations": 0,
    "slowDatabaseOperations": 0,
    "databaseLockErrors": 0,
}


def record_request(
    elapsed_ms,
    *,
    slow=False,
    application_ms=None,
    category="page",
    route="/",
    response_bytes=0,
    status=0,
):
    with _LOCK:
        _COUNTERS["requests"] += 1
        _COUNTERS["slowRequests"] += int(slow)
        _REQUEST_SAMPLES.append(float(elapsed_ms))
        _record_request_breakdown(
            elapsed_ms,
            slow=slow,
            application_ms=application_ms,
            category=category,
            route=route,
            response_bytes=response_bytes,
            status=status,
        )


def record_cache(result):
    counter = {
        "hit": "cacheHits",
        "miss": "cacheMisses",
        "expired": "cacheExpirations",
        "eviction": "cacheEvictions",
    }.get(result)
    if counter:
        if current := _REQUEST_METRICS.get():
            current.cache_hits += int(result == "hit")
            current.cache_misses += int(result in ("miss", "expired"))
        with _LOCK:
            _COUNTERS[counter] += 1


def record_database_operation(elapsed_ms, *, slow=False, locked=False):
    if current := _REQUEST_METRICS.get():
        current.database_operations += 1
        current.database_ms += float(elapsed_ms)
        current.locks += int(locked)
    with _LOCK:
        _COUNTERS["databaseOperations"] += 1
        _COUNTERS["slowDatabaseOperations"] += int(slow)
        _COUNTERS["databaseLockErrors"] += int(locked)
        _DATABASE_SAMPLES.append(float(elapsed_ms))


@contextmanager
def measure_stage(name):
    """Time an existing operation without adding a second log event."""
    started = time.perf_counter()
    try:
        yield
    finally:
        record_stage(name, (time.perf_counter() - started) * 1000)


@contextmanager
def request_stages():
    token = _REQUEST_METRICS.set(_RequestMetrics())
    try:
        yield
    finally:
        _REQUEST_METRICS.reset(token)


def record_asset_source(source):
    if source in {"not_modified", "memory", "precompressed", "disk", "dynamic_gzip"}:
        if current := _REQUEST_METRICS.get():
            current.asset_source = source


def request_timings():
    if not (current := _REQUEST_METRICS.get()):
        return {}
    fields = {}
    if current.asset_source:
        fields["assetSource"] = current.asset_source
    if current.stages:
        fields["stageMs"] = {key: round(ms, 1) for key, ms in current.stages.items()}
    if current.database_operations:
        fields.update(
            sqliteOperations=current.database_operations,
            sqliteMs=round(current.database_ms, 1),
            fetchedRows=current.rows,
            lockErrors=current.locks,
        )
    if current.cache_hits or current.cache_misses:
        fields.update(cacheHits=current.cache_hits, cacheMisses=current.cache_misses)
    return fields


def record_stage(name, elapsed_ms, *, rows=0, size_bytes=0):
    """Fixed operational buckets only: no IDs, SQL, paths or business values."""
    if name not in _STAGE_NAMES:
        return
    if current := _REQUEST_METRICS.get():
        current.stages[name] = current.stages.get(name, 0) + max(0, float(elapsed_ms))
        if name == "database.fetch":
            current.rows += max(int(rows), 0)
    with _LOCK:
        bucket = _STAGES.setdefault(
            name,
            {
                "samples": deque(maxlen=_SAMPLE_LIMIT),
                "operations": 0,
                "rows": 0,
                "bytes": 0,
            },
        )
        bucket["samples"].append(max(float(elapsed_ms), 0))
        bucket["operations"] += 1
        bucket["rows"] += max(int(rows), 0)
        bucket["bytes"] += max(int(size_bytes), 0)


def performance_snapshot(*, cache_entries=0, cache_capacity=0):
    with _LOCK:
        counters = dict(_COUNTERS)
        request_samples = list(_REQUEST_SAMPLES)
        database_samples = list(_DATABASE_SAMPLES)
        request_breakdown = _request_breakdown_snapshot()
        stages = {
            name: {
                "operations": bucket["operations"],
                "rows": bucket["rows"],
                "bytes": bucket["bytes"],
                **_latency_summary(list(bucket["samples"])),
            }
            for name, bucket in sorted(_STAGES.items())
        }
    cache_lookups = counters["cacheHits"] + counters["cacheMisses"] + counters["cacheExpirations"]
    return {
        "uptimeSeconds": round(time.monotonic() - _STARTED_AT, 1),
        "requests": {
            "total": counters["requests"],
            "slow": counters["slowRequests"],
            **_latency_summary(request_samples),
            "breakdown": request_breakdown,
        },
        "cache": {
            "entries": cache_entries,
            "capacity": cache_capacity,
            "hits": counters["cacheHits"],
            "misses": counters["cacheMisses"],
            "expirations": counters["cacheExpirations"],
            "evictions": counters["cacheEvictions"],
            "hitRate": round(counters["cacheHits"] / cache_lookups, 4) if cache_lookups else None,
        },
        "database": {
            "operations": counters["databaseOperations"],
            "slowOperations": counters["slowDatabaseOperations"],
            "lockErrors": counters["databaseLockErrors"],
            **_latency_summary(database_samples),
        },
        "stages": stages,
    }


def reset_performance_metrics():
    """Test helper; production metrics reset naturally on process restart."""
    with _LOCK:
        for key in _COUNTERS:
            _COUNTERS[key] = 0
        _REQUEST_SAMPLES.clear()
        _DATABASE_SAMPLES.clear()
        _REQUEST_BREAKDOWNS.clear()
        _STAGES.clear()


def _latency_summary(samples):
    if not samples:
        return {"sampleCount": 0, "p50Ms": None, "p95Ms": None, "maxMs": None}
    ordered = sorted(samples)
    return {
        "sampleCount": len(ordered),
        "p50Ms": round(_percentile(ordered, 0.5), 1),
        "p95Ms": round(_percentile(ordered, 0.95), 1),
        "maxMs": round(ordered[-1], 1),
    }


def _percentile(ordered, ratio):
    index = min(max(math.ceil(len(ordered) * ratio) - 1, 0), len(ordered) - 1)
    return ordered[index]


# Only known, stable resource names may leave the HTTP boundary. A malformed
# request or a newly added endpoint must never become an arbitrary history key.
_RESOURCES = frozenset(
    """
animal-inspection-attachments animal-inspection-catalog animal-inspection-findings animal-inspection-reference
animal-inspections assistant audit-events auth billing-adjustments billing-monthly-summary billing-rules
billing-settlement-candidates billing-settlements billing-statement-lines billing-statements billing-workflows
bootstrap cage-slots cage-strains dashboard data-quality experiment-applications feedback filter-options health
husbandry iacuc-index infrastructure intake intake-batches occupancies pdf-export-jobs pdf-exports placement-tasks
principal-identities public quantity-sheet-rooms quantity-sheets quarantine racks receptions reimbursement-ledger
reimbursement-records release-announcements researchers rooms settlement-candidates state system technical-services users
""".split()
)
_DETAIL_ROUTES = frozenset(
    """
/api/auth/login /api/auth/logout /api/auth/me /api/public/cage-card
/api/system/environment /api/system/features /api/system/info /api/system/performance-history /api/system/update-check
""".split()
)


def request_observability(path, *, is_download=False):
    """Return a bounded, parameter-free request bucket for telemetry.

    The monitor intentionally keeps only a resource-level API route. Query
    strings, IDs, usernames and other trailing path values never leave the
    request handler, so performance history remains operational metadata.
    """
    if is_download:
        return ("download", "下载")
    if path.startswith("/api/"):
        segments = [part for part in path.split("/") if part]
        resource = segments[1] if len(segments) > 1 else "other"
        detail = "/" + "/".join(segments[:3])
        if detail in _DETAIL_ROUTES:
            return ("api", detail)
        return ("api", f"/api/{resource}" if resource in _RESOURCES else "/api/other")
    if path.startswith("/assets/"):
        return ("static", "/assets")
    if path.startswith("/docs"):
        return ("static", "/docs")
    return ("page", "页面")


def _record_request_breakdown(elapsed_ms, *, slow, application_ms, category, route, response_bytes, status):
    key = (category, route)
    bucket = _REQUEST_BREAKDOWNS.get(key)
    if bucket is None:
        if len(_REQUEST_BREAKDOWNS) >= _REQUEST_BREAKDOWN_LIMIT:
            key = (category, "其他")
            bucket = _REQUEST_BREAKDOWNS.get(key)
        if bucket is None:
            bucket = {
                "category": key[0],
                "route": key[1],
                "total": 0,
                "slow": 0,
                "errors": 0,
                "responseBytes": 0,
                "elapsedSamples": deque(maxlen=_REQUEST_BREAKDOWN_SAMPLE_LIMIT),
                "applicationSamples": deque(maxlen=_REQUEST_BREAKDOWN_SAMPLE_LIMIT),
            }
            _REQUEST_BREAKDOWNS[key] = bucket
    bucket["total"] += 1
    bucket["slow"] += int(slow)
    bucket["errors"] += int(status >= 400)
    bucket["responseBytes"] += max(int(response_bytes or 0), 0)
    bucket["elapsedSamples"].append(float(elapsed_ms))
    bucket["applicationSamples"].append(float(application_ms if application_ms is not None else elapsed_ms))


def _request_breakdown_snapshot():
    items = []
    for bucket in _REQUEST_BREAKDOWNS.values():
        elapsed = _latency_summary(list(bucket["elapsedSamples"]))
        application = _latency_summary(list(bucket["applicationSamples"]))
        items.append(
            {
                "category": bucket["category"],
                "route": bucket["route"],
                "total": bucket["total"],
                "slow": bucket["slow"],
                "errors": bucket["errors"],
                "responseBytes": bucket["responseBytes"],
                **elapsed,
                "applicationP95Ms": application["p95Ms"],
            }
        )
    return sorted(items, key=lambda item: (item["slow"], item["p95Ms"] or 0, item["total"]), reverse=True)
