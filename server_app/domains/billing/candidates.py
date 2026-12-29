from server_app.cache import cache_generation, cache_get, cache_key, cache_set
from server_app.repositories.billing_candidate_batches import (
    quantity_settlement_groups_many,
    upsert_candidate_snapshots_many,
)
from server_app.repositories.billing_candidates import (
    QUANTITY_SETTLEMENT_CALCULATION_VERSION,
    billing_candidate_snapshot_registry_needs_sync,
    delete_billing_candidate_snapshot,
    get_billing_candidate_snapshot,
    get_quantity_settlement_group,
    list_billing_candidate_snapshot_keys,
    list_billing_candidate_snapshots_page,
    list_dashboard_billing_candidate_snapshots,
    list_quantity_settlement_groups,
    mark_billing_candidate_snapshots_stale,
    sync_billing_candidate_snapshot_registry,
    upsert_billing_candidate_snapshot,
)

SETTLEMENT_CANDIDATE_PAGE_CACHE_TTL_SECONDS = 15


def dashboard_candidate_snapshots(conn, month, calculate=None, now=None, *, prepare_calculations=None):
    """Read dashboard candidates without applying the settlement worklist exclusions.

    When calculation is supplied, bring every stale or uncalculated candidate in
    the requested period up to date before the dashboard aggregates it. A prior
    calculation error is retained until its source changes instead of retried
    on every dashboard read.
    """
    source_type = "quantity_sheet"
    if calculate is not None and billing_candidate_snapshot_registry_needs_sync(
        conn, source_type, QUANTITY_SETTLEMENT_CALCULATION_VERSION
    ):
        _prepare_dashboard_registry(conn, month, calculate, prepare_calculations, now)

    rows = list_dashboard_billing_candidate_snapshots(conn, source_type, month)
    if calculate is None:
        return rows

    refresh_keys = [
        (row["month"], row["pi"])
        for row in rows
        if row["is_stale"] or (row["total_amount"] is None and not row["error_message"])
    ]
    if refresh_keys:
        _refresh_snapshot_keys(conn, refresh_keys, calculate, source_type, now, prepare_calculations)
        rows = list_dashboard_billing_candidate_snapshots(conn, source_type, month)
    return rows


def _reset_prepared(calculate, prepare_calculations):
    # Loading billing.snapshot_codec from the storage adapter must not import
    # the frozen-statement reader before that adapter has finished loading.
    from .candidate_calculation import CandidateCalculation

    for prepared in (calculate, getattr(prepare_calculations, "__self__", None)):
        if isinstance(prepared, CandidateCalculation):
            prepared.reset_prepared()


def _prepare_dashboard_registry(conn, month, calculate, prepare_calculations, now):
    if conn.in_transaction or prepare_calculations is None:
        sync_billing_candidate_snapshot_registry(conn, "quantity_sheet", now or "")
        return
    revision = conn.execute("PRAGMA data_version").fetchone()[0]
    groups = list_quantity_settlement_groups(conn)
    keys = [(g["month"], g["pi"]) for g in groups if month == "all" or g["month"] == month]
    prepare_calculations(keys)
    caller_started_write = conn.in_transaction
    if not caller_started_write:
        conn.execute("BEGIN IMMEDIATE")
    if caller_started_write or conn.execute("PRAGMA data_version").fetchone()[0] != revision:
        _reset_prepared(calculate, prepare_calculations)
        groups = None
    sync_billing_candidate_snapshot_registry(conn, "quantity_sheet", now or "", groups=groups)


def list_settlement_candidates(
    conn, filters, calculate, source_type="quantity_sheet", now=None, *, prepare_calculations=None
):
    _cache_generation = cache_generation()
    response_cache_key = cache_key(
        "quantity_sheets::settlement_candidates::list",
        source_type=source_type,
        limit=filters["limit"],
        offset=filters["offset"],
        sort_key=filters.get("sortKey", ""),
        sort_dir=filters.get("sortDir", ""),
        column_filters=filters.get("columnFilters", {}),
        person_filter_mode=filters.get("personFilterMode", ""),
    )
    cached = cache_get(response_cache_key, connection=conn)
    if cached is not None:
        return cached

    prepare_settlement_candidate_registry(conn, source_type, now)
    sort_key = filters.get("sortKey")
    column_filters = filters.get("columnFilters") or {}
    if sort_key == "amount" or bool(column_filters.get("amount")):
        _refresh_matching_stale_snapshots(conn, filters, calculate, source_type, now, prepare_calculations)

    payload = list_billing_candidate_snapshots_page(conn, source_type, filters)
    stale_page_keys = [(item["month"], item["pi"]) for item in payload["items"] if item.get("isStale")]
    if stale_page_keys:
        _refresh_snapshot_keys(conn, stale_page_keys, calculate, source_type, now, prepare_calculations)
        payload = list_billing_candidate_snapshots_page(conn, source_type, filters)

    managers = _quantity_sheet_managers(conn, [(item["month"], item["pi"]) for item in payload["items"]])
    payload["items"] = [
        _public_candidate(item, managers.get(f"{item['month']}::{item['pi']}", "")) for item in payload["items"]
    ]
    return cache_set(
        response_cache_key,
        payload,
        ttl_seconds=SETTLEMENT_CANDIDATE_PAGE_CACHE_TTL_SECONDS,
        expected_generation=_cache_generation if conn.in_transaction is not True else -1,
    )


def refresh_settlement_candidate_snapshot(conn, month, pi_name, calculate, source_type="quantity_sheet", now=None):
    group = get_quantity_settlement_group(conn, month, pi_name)
    if not group:
        return None
    return _refresh_snapshot(conn, group, calculate, source_type, now)


def prepare_settlement_candidate_registry(conn, source_type="quantity_sheet", now=None):
    if billing_candidate_snapshot_registry_needs_sync(
        conn,
        source_type,
        QUANTITY_SETTLEMENT_CALCULATION_VERSION if source_type == "quantity_sheet" else "",
    ):
        sync_billing_candidate_snapshot_registry(conn, source_type, now or "")


def refresh_settlement_candidate_snapshots(conn, keys, calculate, *, now=None, prepare_calculations=None):
    """Publish a complete request batch with the same concurrent-commit fence."""
    _refresh_snapshot_keys(conn, keys, calculate, "quantity_sheet", now, prepare_calculations)


def invalidate_settlement_candidate_snapshots(conn, keys, source_type="quantity_sheet", now=None):
    timestamp = now or ""
    resolved = set()
    for month, pi_name in keys:
        if not month or not pi_name:
            continue
        group = get_quantity_settlement_group(conn, month, pi_name) if source_type == "quantity_sheet" else None
        if group is None:
            delete_billing_candidate_snapshot(conn, month, pi_name, source_type)
            continue
        snapshot = get_billing_candidate_snapshot(conn, month, pi_name, source_type)
        if snapshot is None or snapshot.get("sourceFingerprint", "") != group.get("sourceFingerprint", ""):
            upsert_billing_candidate_snapshot(
                conn,
                {
                    "month": month,
                    "pi": pi_name,
                    "sourceType": source_type,
                    "iacucs": group.get("iacucs", []),
                    "totalAmount": None,
                    "error": "",
                    "stale": True,
                    "updatedAt": timestamp,
                    "sourceFingerprint": group.get("sourceFingerprint", ""),
                },
            )
        resolved.add((month, pi_name))
    mark_billing_candidate_snapshots_stale(conn, source_type, resolved, timestamp)


def update_settlement_candidate_snapshot_from_statement(
    conn, month, pi_name, statement, source_type="quantity_sheet", now=None
):
    group = get_quantity_settlement_group(conn, month, pi_name)
    if not group:
        return None
    payload = {
        "month": month,
        "pi": pi_name,
        "sourceType": source_type,
        "iacucs": group.get("iacucs", []),
        "totalAmount": float(statement.get("totalAmount", 0) or 0),
        "error": "",
        "stale": False,
        "updatedAt": now or statement.get("generatedAt", "") or "",
        "sourceFingerprint": group.get("sourceFingerprint", ""),
    }
    upsert_billing_candidate_snapshot(conn, payload)
    snapshot = get_billing_candidate_snapshot(conn, month, pi_name, source_type)
    return _public_candidate(snapshot) if snapshot else None


def _refresh_matching_stale_snapshots(conn, filters, calculate, source_type, now, prepare_calculations):
    stale_keys = [
        (item["month"], item["pi"])
        for item in list_billing_candidate_snapshot_keys(
            conn,
            source_type=source_type,
            filters=filters,
            stale_only=True,
            exclude_amount=True,
        )
    ]
    _refresh_snapshot_keys(conn, stale_keys, calculate, source_type, now, prepare_calculations)


def _refresh_snapshot_keys(conn, keys, calculate, source_type, now, prepare_calculations):
    keys = sorted({(month, pi_name) for month, pi_name in keys if month and pi_name})
    if not keys:
        return
    # Prepare every lightweight snapshot before locking, including later SQL batches.
    # Fence publication against intervening commits; retain any caller-owned transaction.
    revision = conn.execute("PRAGMA data_version").fetchone()[0] if not conn.in_transaction else None
    if prepare_calculations is not None:
        prepare_calculations(keys)
    groups = quantity_settlement_groups_many(conn, keys)
    snapshots = [_snapshot_payload(groups[key], calculate, source_type, now) for key in keys if key in groups]
    if not snapshots:
        return
    if revision is not None:
        if not conn.in_transaction:
            conn.execute("BEGIN IMMEDIATE")
        if conn.execute("PRAGMA data_version").fetchone()[0] != revision:
            _reset_prepared(calculate, prepare_calculations)
            # A conflict discards all prepared results, including issued headers.
            # Recalculate under the existing write lock without committing the caller.
            return _refresh_snapshot_keys(conn, keys, calculate, source_type, now, prepare_calculations)
    upsert_candidate_snapshots_many(conn, snapshots)


def _refresh_snapshot(conn, group, calculate, source_type, now):
    payload = _snapshot_payload(group, calculate, source_type, now)
    upsert_billing_candidate_snapshot(conn, payload)
    return get_billing_candidate_snapshot(conn, group["month"], group["pi"], source_type)


def _snapshot_payload(group, calculate, source_type, now):
    month = group["month"]
    pi_name = group["pi"]
    try:
        statement = calculate(month, pi_name)
        payload = {
            "month": month,
            "pi": pi_name,
            "sourceType": source_type,
            "iacucs": group.get("iacucs", []),
            "totalAmount": float(statement.get("totalAmount", 0) or 0),
            "error": "",
            "stale": False,
            "updatedAt": now or statement.get("generatedAt", "") or "",
            "sourceFingerprint": group.get("sourceFingerprint", ""),
        }
    except ValueError as exc:
        payload = {
            "month": month,
            "pi": pi_name,
            "sourceType": source_type,
            "iacucs": group.get("iacucs", []),
            "totalAmount": None,
            "error": str(exc),
            "stale": False,
            "updatedAt": now or "",
            "sourceFingerprint": group.get("sourceFingerprint", ""),
        }
    return payload


def _quantity_sheet_managers(conn, keys):
    cleaned = sorted({(str(month or "").strip(), str(pi or "").strip()) for month, pi in keys if month and pi})
    if not cleaned:
        return {}
    placeholders = ", ".join("(?, ?)" for _ in cleaned)
    rows = conn.execute(
        f"""
        SELECT month, pi, manager
        FROM quantity_sheets
        WHERE (month, pi) IN ({placeholders})
          AND TRIM(COALESCE(manager, '')) != ''
        """,
        [value for pair in cleaned for value in pair],
    ).fetchall()
    managers = {}
    for row in rows:
        managers.setdefault((row["month"], row["pi"]), set()).add(str(row["manager"]).strip())
    return {f"{month}::{pi}": "、".join(sorted(names)) for (month, pi), names in managers.items()}


def _public_candidate(item, manager=""):
    return {
        "id": item["id"],
        "month": item["month"],
        "pi": item["pi"],
        "iacucs": list(item.get("iacucs") or []),
        "manager": manager or "",
        "totalAmount": item.get("totalAmount"),
        "error": item.get("error", ""),
        "hasWorkflow": bool(item.get("hasWorkflow")),
        "workflowId": item.get("workflowId", ""),
        "workflowStatus": item.get("workflowStatus", ""),
    }
