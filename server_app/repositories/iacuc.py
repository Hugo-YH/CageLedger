import json
import os
import tempfile
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from server_app.cache import (
    cache_build_lock,
    cache_generation,
    cache_get,
    cache_set,
    invalidate_data_cache,
    invalidate_data_cache_prefixes,
)

from .payload import dump_json

_INDEX_CACHE_KEY = "iacuc_index"
_SEARCH_INDEX_CACHE_KEY = "iacuc_search_index"
IACUC_INDEX_CACHE_KEYS = (_INDEX_CACHE_KEY, _SEARCH_INDEX_CACHE_KEY)
IACUC_INDEX_CLIENT_KEYS = ("iacuc", "project", "pi", "owner", "funding", "projectStartDate", "projectEndDate")


def list_experiment_application_payloads(conn):
    """Return the current imported application records in stable import order."""
    rows = conn.execute("SELECT payload FROM experiment_applications ORDER BY rowid").fetchall()
    return [json.loads(row["payload"]) for row in rows]


def read_iacuc_index(conn, iacuc_index_path, legacy_iacuc_index_path):
    return _read_iacuc_index(conn, iacuc_index_path, legacy_iacuc_index_path, _INDEX_CACHE_KEY)


def read_iacuc_search_index(conn, iacuc_index_path, legacy_iacuc_index_path):
    """Cache the search fields independently of the full imported application records."""
    return _read_iacuc_index(
        conn, iacuc_index_path, legacy_iacuc_index_path, _SEARCH_INDEX_CACHE_KEY, project=_project_search_item
    )


def _project_search_item(item):
    if not isinstance(item, dict):
        return item
    # A missing IACUC and an explicit null retain different search behavior.
    return {key: item[key] for key in IACUC_INDEX_CLIENT_KEYS if key in item}


def _read_iacuc_index(conn, iacuc_index_path, legacy_iacuc_index_path, cache_key, *, project=None):
    cached = cache_get(cache_key, connection=conn)
    if cached is not None:
        return cached
    with cache_build_lock(cache_key, conn):
        _cache_generation = cache_generation()
        cached = cache_get(cache_key, connection=conn)
        if cached is not None:
            return cached
        return cache_set(
            cache_key,
            _load_iacuc_index(conn, iacuc_index_path, legacy_iacuc_index_path, project),
            expected_generation=_cache_generation if conn.in_transaction is not True else -1,
        )


def _load_iacuc_index(conn, iacuc_index_path, legacy_iacuc_index_path, project):
    with closing(conn.execute("SELECT payload, imported_at FROM experiment_applications ORDER BY rowid")) as cursor:
        if project is None:
            rows = cursor.fetchall()
            items = [json.loads(row["payload"]) for row in rows]
            imported_at = [row["imported_at"] for row in rows]
        else:
            items, imported_at = [], []
            for row in cursor:
                items.append(project(json.loads(row["payload"])))
                imported_at.append(row["imported_at"])
    if items:
        return {"items": items, "count": len(items), "updatedAt": max(imported_at), "source": "database"}

    path = iacuc_index_path if iacuc_index_path.exists() else legacy_iacuc_index_path
    if not path.exists():
        return {"items": [], "count": 0, "updatedAt": None, "source": None}
    items = json.loads(path.read_text(encoding="utf-8"))
    updated_at = datetime.fromtimestamp(path.stat().st_mtime, UTC).isoformat()
    if project is not None and isinstance(items, list):
        items = [project(item) for item in items]
    return {
        "items": items,
        "count": len(items),
        "updatedAt": updated_at,
        "source": "data" if path == iacuc_index_path else "legacy",
    }


def filter_iacuc_index(payload, q, limit=80):
    """Server-side IACUC lookup: prefix-first matching with a bounded result set."""
    query = (q or "").strip().upper()
    items = payload.get("items", [])
    if not query:
        return {**payload, "items": items[:limit], "count": len(items)}
    matched = [item for item in items if query in str(item.get("iacuc", "")).strip().upper()]
    matched.sort(
        key=lambda item: (
            not str(item.get("iacuc", "")).strip().upper().startswith(query),
            str(item.get("iacuc", "")).strip().upper(),
        )
    )
    return {**payload, "items": matched[:limit], "count": len(matched)}


def lookup_iacuc_principals(payload, codes):
    """Exact, bounded statistics reads, retaining missing and ambiguous projects."""
    if (
        not isinstance(codes, list)
        or not 1 <= len(codes) <= 200
        or any(not isinstance(code, str) or not code.strip() or len(code) > 200 for code in codes)
    ):
        raise ValueError("请提供1至200个有效的 IACUC 编号")
    counts = dict.fromkeys((code.strip().upper() for code in codes), 0)
    items = []
    for item in payload.get("items", []):
        code = str(item.get("iacuc") or "").strip().upper()
        if code not in counts:
            continue
        counts[code] += 1
        if counts[code] <= 80:
            items.append({"iacuc": item.get("iacuc"), "pi": item.get("pi")})
    return {"items": items, "counts": counts, "updatedAt": payload.get("updatedAt")}


def replace_experiment_applications(conn, items, imported_at, application_payload):
    conn.execute("DELETE FROM experiment_applications")
    for index, item in enumerate(items, start=1):
        normalized = application_payload(item, imported_at)
        conn.execute(
            """
            INSERT INTO experiment_applications (
                id, iacuc, raw_iacuc, project, pi, owner, funding, imported_at, payload
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                normalized.get("id") or f"app-{index:06d}",
                normalized["iacuc"],
                normalized.get("rawIacuc", ""),
                normalized.get("project", ""),
                normalized.get("pi", ""),
                normalized.get("owner", ""),
                normalized.get("funding", ""),
                imported_at,
                dump_json(normalized),
            ),
        )
    invalidate_data_cache(
        *IACUC_INDEX_CACHE_KEYS, "principal_identities", "principal_types_by_pi", "applications_by_iacuc"
    )
    invalidate_data_cache_prefixes("quantity_sheets::", "billing_workflows::")


def save_iacuc_index_file(iacuc_index_path, items):
    iacuc_index_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=iacuc_index_path.parent, prefix=".iacuc-index-", delete=False
        ) as temporary:
            temporary_path = Path(temporary.name)
            temporary.write(json.dumps(items, ensure_ascii=False, indent=2) + "\n")
            temporary.flush()
            os.fsync(temporary.fileno())
        os.replace(temporary_path, iacuc_index_path)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)
