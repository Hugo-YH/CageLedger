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
from server_app.performance import measure_stage

from .application_index import SEARCH_FIELDS as IACUC_INDEX_CLIENT_KEYS
from .application_index import exact_first, principal_rows, ranked_matches, search_rows
from .payload import dump_json

_INDEX_CACHE_KEY = "iacuc_index"
_SEARCH_INDEX_CACHE_KEY = "iacuc_search_index"
_PAGE_CACHE_KEY = "iacuc_search_page"
_EXPIRY_CACHE_KEY = "iacuc_expiry_index"
_EXPIRY_KEYS = ("iacuc", "projectEndDate")
IACUC_INDEX_CACHE_KEYS = (_INDEX_CACHE_KEY, _SEARCH_INDEX_CACHE_KEY, _EXPIRY_CACHE_KEY, _PAGE_CACHE_KEY)


def list_experiment_application_payloads(conn):
    """Return the current imported application records in stable import order."""
    rows = conn.execute("SELECT payload FROM experiment_applications ORDER BY rowid").fetchall()
    return [json.loads(row["payload"]) for row in rows]


def read_iacuc_index(conn, iacuc_index_path, legacy_iacuc_index_path):
    return _read_iacuc_index(conn, iacuc_index_path, legacy_iacuc_index_path, _INDEX_CACHE_KEY)


@measure_stage("iacuc_index.page")
def _indexed_page(conn, query, limit):
    # One bounded last-page slot. Different searches never wait on each
    # other's SQL, and new keystrokes cannot grow the cache's key count.
    identity = (query, limit)

    def current_page():
        return cache_get(_PAGE_CACHE_KEY, connection=conn, accept=lambda page: page[0] == identity)

    if (page := current_page()) is not None:
        return page
    with cache_build_lock((_PAGE_CACHE_KEY, identity), conn):
        generation = cache_generation()
        if (page := current_page()) is not None:
            return page
        first = exact_first(conn, query) if query and limit == 1 else None
        rows = [first] if first is not None else ranked_matches(conn, query, limit)
        if rows is None:
            return None
        stamp, count, _ = rows[0]
        page = identity, stamp, count, tuple(fields for _, _, fields in rows if fields is not None)
        return cache_set(_PAGE_CACHE_KEY, page, expected_generation=-1 if conn.in_transaction else generation)


def indexed_iacuc_matches(conn, q, limit):
    query = (q or "").strip().upper()
    cached = cache_get(_SEARCH_INDEX_CACHE_KEY, connection=conn)
    if cached is not None:
        with measure_stage("iacuc_index.filter"):
            return filter_iacuc_index(cached, query, limit)
    page = _indexed_page(conn, query, limit)
    if page is None:
        return None
    _, stamp, count, rows = page
    items = [dict(zip(IACUC_INDEX_CLIENT_KEYS, json.loads(fields), strict=True)) for fields in rows]
    return {"items": items, "count": count, "updatedAt": stamp, "source": "database"}


def read_iacuc_expiry_index(conn, iacuc_index_path, legacy_iacuc_index_path):
    cached = cache_get(_SEARCH_INDEX_CACHE_KEY, connection=conn)
    if cached is not None:
        return cached
    return _read_iacuc_index(conn, iacuc_index_path, legacy_iacuc_index_path, _EXPIRY_CACHE_KEY, project=_EXPIRY_KEYS)


def read_iacuc_search_index(conn, iacuc_index_path, legacy_iacuc_index_path):
    """Cache the search fields independently of the full imported application records."""
    return _read_iacuc_index(
        conn, iacuc_index_path, legacy_iacuc_index_path, _SEARCH_INDEX_CACHE_KEY, project=IACUC_INDEX_CLIENT_KEYS
    )


def _project_search_item(item, keys):
    if not isinstance(item, dict):
        return item
    # A missing IACUC and an explicit null retain different search behavior.
    return {key: item[key] for key in keys if key in item}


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


def _project_rows(rows, keys):
    # Each indexed value is a complete JSON array. Decode a small page in one
    # pass, retaining the original Python handling for historical payloads.
    packed = ",".join(row[0] or "null" for row in rows)
    for (_, _, raw), values in zip(rows, json.loads(f"[{packed}]"), strict=True):
        if values is None:
            yield _project_search_item(json.loads(raw), keys)
        elif keys == _EXPIRY_KEYS:
            code, end = values
            yield {"iacuc": code, "projectEndDate": end}
        else:
            yield dict(zip(keys, values, strict=True))


def _load_iacuc_index(conn, iacuc_index_path, legacy_iacuc_index_path, project):
    if project is None:
        rows = conn.execute("SELECT payload, imported_at FROM experiment_applications ORDER BY rowid").fetchall()
        items = [json.loads(row["payload"]) for row in rows]
        imported_at = [row["imported_at"] for row in rows]
    else:
        items, imported_at = [], []
        with closing(search_rows(conn, expiry=project == _EXPIRY_KEYS)) as cursor:
            while rows := cursor.fetchmany(128):
                items.extend(_project_rows(rows, project))
                imported_at.append(max(row[1] for row in rows))
    if items:
        return {"items": items, "count": len(items), "updatedAt": max(imported_at), "source": "database"}

    path = iacuc_index_path if iacuc_index_path.exists() else legacy_iacuc_index_path
    if not path.exists():
        return {"items": [], "count": 0, "updatedAt": None, "source": None}
    items = json.loads(path.read_text(encoding="utf-8"))
    updated_at = datetime.fromtimestamp(path.stat().st_mtime, UTC).isoformat()
    if project is not None and isinstance(items, list):
        items = [_project_search_item(item, project) for item in items]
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


def read_principal_candidates(conn, index_path, legacy_path, wanted):
    """Fetch only candidate codes and names. Each caller must check its exact code."""
    rows = principal_rows(conn, wanted)
    if not rows:
        return read_iacuc_search_index(conn, index_path, legacy_path)
    items = []
    for _, rid, fields, raw in rows:
        if rid is None:
            continue
        if fields is None:
            item = json.loads(raw)
            items.append({"iacuc": item.get("iacuc"), "pi": item.get("pi")})
        else:
            code, pi = json.loads(fields)
            items.append({"iacuc": code, "pi": pi})
    return {"items": items, "updatedAt": rows[0][0]}


def _principal_counts(codes):
    if (
        not isinstance(codes, list)
        or not 1 <= len(codes) <= 200
        or any(not isinstance(code, str) or not code.strip() or len(code) > 200 for code in codes)
    ):
        raise ValueError("请提供1至200个有效的 IACUC 编号")
    return dict.fromkeys((code.strip().upper() for code in codes), 0)


def read_iacuc_principals(conn, index_path, legacy_path, codes):
    counts = _principal_counts(codes)
    payload = read_principal_candidates(conn, index_path, legacy_path, counts)
    return _principal_result(payload, counts)


def lookup_iacuc_principals(payload, codes):
    """Exact, bounded statistics reads, retaining missing and ambiguous projects."""
    return _principal_result(payload, _principal_counts(codes))


def _principal_result(payload, counts):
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
