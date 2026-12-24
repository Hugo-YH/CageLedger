"""API assembly: namespace delegates, lightweight system routes, then domain actions."""

import sqlite3
from http import HTTPStatus
from urllib.parse import parse_qs, urlparse

from server_app.config import DB_PATH
from server_app.db import connect_db
from server_app.domains.administration import (
    acknowledge_release_announcement,
    acknowledge_release_announcements,
    release_announcement_status,
    system_info,
    user_from_token,
)
from server_app.domains.administration.auth import session_account
from server_app.domains.husbandry.routes import handle as husbandry_handler
from server_app.domains.reception.certificate_routes import handle as reception_certificate_handler
from server_app.domains.reception.routes import prepare as prepare_reception
from server_app.domains.reception.routes import read as read_reception
from server_app.domains.system_features.session import session_payload
from server_app.runtime_logging import log_stage
from server_app.web.cage_strains import cage_strains_handler
from server_app.web.iacuc import iacuc_expiry_handler, iacuc_index_handler, iacuc_lookup_handler
from server_app.web.intake_ai import (
    intake_ai_parse_handler,
    intake_recognition_image_handler,
    intake_recognition_upload_handler,
)
from server_app.web.intake_reads import intake_print_data_handler, intake_statistics_data_handler
from server_app.web.intake_recognition_merge import intake_recognition_preview_handler
from server_app.web.intake_status import revert_intake_status_handler
from server_app.web.intake_strain import intake_strain_standardize_handler
from server_app.web.response import JsonResponse
from server_app.web.route_registration import register_domain_routes
from server_app.web.router import Router
from server_app.web.server import account_database


def current_session_response(handler, params):
    query = parse_qs(urlparse(handler.path).query)
    include = query.get("include", [])
    if include in (["features"], ["workspace"]):
        with account_database(handler, connect_db) as conn:
            conn.execute("BEGIN")
            with log_stage("workspace", "account", component="auth", slow_only=True):
                history = None
                if include == ["workspace"] and query.get("includeAnnouncements") == ["1"]:
                    try:
                        user, history = session_account(conn, handler.session_token(), include_announcements=True)
                    except sqlite3.Error:
                        # The independent announcement route can retry. An optional
                        # projection must never prevent session renewal.
                        user = user_from_token(conn, handler.session_token())
                else:
                    user = user_from_token(conn, handler.session_token())
            if not user:
                return JsonResponse({"user": None}, HTTPStatus.UNAUTHORIZED)
            handler._actor_id = user["id"]
            payload = session_payload(conn, user, True, include_assistant=include == ["workspace"])
            if history is not None:
                payload["releaseAnnouncements"] = history
            return JsonResponse(payload)
    user = handler.current_user()
    if not user:
        return JsonResponse({"user": None}, HTTPStatus.UNAUTHORIZED)
    return JsonResponse({"user": user})


def get_release_announcement_status(handler, params):
    with account_database(handler, connect_db) as conn:
        user = user_from_token(conn, handler.session_token())
        if not user:
            return JsonResponse({"error": "请先登录"}, HTTPStatus.UNAUTHORIZED)
        handler._actor_id = user["id"]
        return JsonResponse(release_announcement_status(conn, user["id"], params["version"]))


def post_release_announcement_acknowledgement(handler, params):
    user = handler.current_user()
    if not user:
        return JsonResponse({"error": "请先登录"}, HTTPStatus.UNAUTHORIZED)
    handler._actor_id = user["id"]
    with connect_db() as conn:
        return JsonResponse(acknowledge_release_announcement(conn, user["id"], params["version"]))


def get_release_announcement_acknowledgements(handler, _params):
    with account_database(handler, connect_db) as conn:
        user, history = session_account(conn, handler.session_token(), include_announcements=True)
        if not user:
            return JsonResponse({"error": "请先登录"}, HTTPStatus.UNAUTHORIZED)
        handler._actor_id = user["id"]
        return JsonResponse(history)


def post_release_announcement_acknowledgements(handler, _params):
    user = handler.current_user()
    if not user:
        return JsonResponse({"error": "请先登录"}, HTTPStatus.UNAUTHORIZED)
    handler._actor_id = user["id"]
    try:
        body = handler.read_json_body()
        versions = body.get("versions")
        with connect_db() as conn:
            return JsonResponse(acknowledge_release_announcements(conn, user["id"], versions))
    except ValueError as exc:
        return JsonResponse({"error": str(exc)}, HTTPStatus.BAD_REQUEST)


API_ROUTER = Router()
register_domain_routes(API_ROUTER, early=True)
API_ROUTER.add(
    "GET", r"/api/health", lambda h, p: JsonResponse({"ok": True, "database": str(DB_PATH), "system": system_info()})
)
API_ROUTER.add("GET", r"/api/system/info", lambda handler, params: JsonResponse(system_info()))
API_ROUTER.add("GET", r"/api/iacuc-index", iacuc_index_handler)
API_ROUTER.add("GET", r"/api/iacuc-index/expiry", iacuc_expiry_handler)
API_ROUTER.add("POST", r"/api/iacuc-index/lookup", iacuc_lookup_handler)
API_ROUTER.add("POST", r"/api/intake/ai-parse", intake_ai_parse_handler)
API_ROUTER.add("POST", r"/api/intake/recognition-uploads", intake_recognition_upload_handler)
API_ROUTER.add("POST", r"/api/intake-batches/print-data", intake_print_data_handler)
API_ROUTER.add("POST", r"/api/intake-batches/statistics-data", intake_statistics_data_handler)
API_ROUTER.add("POST", r"/api/intake-batches/revert-status", revert_intake_status_handler)
API_ROUTER.add("POST", r"/api/intake-batches/recognition-preview", intake_recognition_preview_handler)
API_ROUTER.add("GET", r"/api/husbandry/purchases", husbandry_handler)
API_ROUTER.add("POST", r"/api/husbandry/check", husbandry_handler)
API_ROUTER.add("POST", r"/api/husbandry/report", husbandry_handler)
API_ROUTER.add("POST", r"/api/husbandry/export", husbandry_handler)
API_ROUTER.add("POST", r"/api/husbandry/isolation", husbandry_handler)
API_ROUTER.add("GET", r"/api/receptions", read_reception)
API_ROUTER.add("GET", r"/api/receptions/filter-options", read_reception)
API_ROUTER.add("POST", r"/api/receptions/preview", prepare_reception)
API_ROUTER.add("POST", r"/api/receptions/export", prepare_reception)
API_ROUTER.add("GET", r"/api/receptions/(?P<batchId>[^/]+)/registration", reception_certificate_handler)
API_ROUTER.add("PUT", r"/api/receptions/(?P<batchId>[^/]+)/registration", reception_certificate_handler)
API_ROUTER.add("POST", r"/api/receptions/(?P<batchId>[^/]+)/certificates", reception_certificate_handler)
API_ROUTER.add(
    "POST",
    r"/api/receptions/(?P<batchId>[^/]+)/certificates/(?P<attachmentId>[a-f0-9]{32})/recognize",
    reception_certificate_handler,
)
API_ROUTER.add(
    "GET",
    r"/api/receptions/(?P<batchId>[^/]+)/certificates/(?P<attachmentId>[a-f0-9]{32})/file",
    reception_certificate_handler,
)
API_ROUTER.add(
    "GET",
    r"/api/receptions/(?P<batchId>[^/]+)/certificates/(?P<attachmentId>[a-f0-9]{32})/preview",
    reception_certificate_handler,
)
API_ROUTER.add(
    "GET",
    r"/api/intake-batches/(?P<batchId>[^/]+)/recognition-images/(?P<imageId>[a-f0-9]{32})",
    intake_recognition_image_handler,
)
API_ROUTER.add("POST", r"/api/intake/standardize-strain", intake_strain_standardize_handler)
API_ROUTER.add("GET", r"/api/cage-strains", cage_strains_handler)
API_ROUTER.add("GET", r"/api/auth/me", current_session_response)
API_ROUTER.add("GET", r"/api/release-announcements", get_release_announcement_acknowledgements)
API_ROUTER.add("POST", r"/api/release-announcements/acknowledge", post_release_announcement_acknowledgements)
API_ROUTER.add(
    "GET",
    r"/api/release-announcements/(?P<version>[A-Za-z0-9][A-Za-z0-9._-]{0,63})",
    get_release_announcement_status,
)
API_ROUTER.add(
    "POST",
    r"/api/release-announcements/(?P<version>[A-Za-z0-9][A-Za-z0-9._-]{0,63})/acknowledge",
    post_release_announcement_acknowledgement,
)
register_domain_routes(API_ROUTER)
