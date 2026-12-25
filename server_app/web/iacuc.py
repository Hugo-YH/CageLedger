from http import HTTPStatus
from urllib.parse import parse_qs, urlparse

from server_app.config import IACUC_INDEX_PATH, LEGACY_IACUC_INDEX_PATH
from server_app.db import connect_db
from server_app.repositories.iacuc import (
    IACUC_INDEX_CLIENT_KEYS,
    filter_iacuc_index,
    first_iacuc_match,
    lookup_iacuc_principals,
    read_iacuc_expiry_index,
    read_iacuc_search_index,
)
from server_app.runtime_logging import log_stage
from server_app.web import JsonResponse
from server_app.web.server import list_database


def iacuc_index_handler(handler, _params):
    user = handler.current_user()
    if not user:
        return JsonResponse({"error": "请先登录"}, HTTPStatus.UNAUTHORIZED)
    query = parse_qs(urlparse(handler.path).query)
    q = query.get("q", [""])[0]
    limit = _bounded_int(query.get("limit", [""])[0], 80, 1, 500)
    with (
        log_stage("iacuc_index", "load", component="iacuc", slow_only=True),
        list_database(handler, connect_db) as conn,
    ):
        result = first_iacuc_match(conn, q) if limit == 1 else None
        if result is None:
            payload = read_iacuc_search_index(conn, IACUC_INDEX_PATH, LEGACY_IACUC_INDEX_PATH)
    if result is None:
        with log_stage("iacuc_index", "filter", component="iacuc", slow_only=True):
            result = filter_iacuc_index(payload, q, limit)
    result["items"] = [{key: item.get(key) for key in IACUC_INDEX_CLIENT_KEYS} for item in result["items"]]
    return JsonResponse(result)


def iacuc_expiry_handler(handler, _params):
    """精简的 IACUC 到期日索引，仅返回编码与到期日，供列表页批量标记即将到期。"""
    user = handler.current_user()
    if not user:
        return JsonResponse({"error": "请先登录"}, HTTPStatus.UNAUTHORIZED)
    with (
        log_stage("iacuc_index", "expiry", component="iacuc", slow_only=True),
        list_database(handler, connect_db) as conn,
    ):
        payload = read_iacuc_expiry_index(conn, IACUC_INDEX_PATH, LEGACY_IACUC_INDEX_PATH)
    items = [
        {"iacuc": item.get("iacuc"), "projectEndDate": item.get("projectEndDate")}
        for item in payload.get("items", [])
        if item.get("iacuc")
    ]
    return JsonResponse({"items": items, "count": len(items)})


def iacuc_lookup_handler(handler, _params):
    """Read current principal names for a bounded set of exact ethics codes."""
    if not handler.current_user():
        return JsonResponse({"error": "请先登录"}, HTTPStatus.UNAUTHORIZED)
    try:
        body = handler.read_json_body()
        codes = body.get("codes") if isinstance(body, dict) else None
        with (
            log_stage("iacuc_index", "principals", component="iacuc", slow_only=True),
            list_database(handler, connect_db) as conn,
        ):
            conn.execute("PRAGMA query_only=ON")
            payload = read_iacuc_search_index(conn, IACUC_INDEX_PATH, LEGACY_IACUC_INDEX_PATH)
        return JsonResponse(lookup_iacuc_principals(payload, codes))
    except ValueError as exc:
        return JsonResponse({"error": str(exc)}, HTTPStatus.BAD_REQUEST)


def _bounded_int(value, default, min_value, max_value):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(min_value, min(number, max_value))
