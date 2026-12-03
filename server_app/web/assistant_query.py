"""HTTP adapters for the business data assistant and its access settings."""

import json
import sqlite3
from http import HTTPStatus
from time import monotonic

from server_app.db import connect_db
from server_app.domains.assistant_query import settings
from server_app.domains.assistant_query.conversation import AssistantModelError, AssistantUnavailable, ask
from server_app.domains.assistant_query.model import QueryError, QueryLimitError
from server_app.domains.assistant_query.paging import PageExpired
from server_app.domains.assistant_query.query import describe_catalog, query_data, query_page
from server_app.runtime_logging import emit_event
from server_app.shared.concurrency import StaleWriteError

MAX_ASSISTANT_BODY = 64 * 1024
SETTINGS_PATH = "/api/assistant/settings"
ACCESS_PATH = "/api/assistant/access"
PAGE_PATH = "/api/assistant/query/page"
ASK_STREAM_TYPE = "application/x-ndjson"


class AskStream:
    def __init__(self, handler):
        self.handler = handler
        self.started = False

    def write(self, event):
        line = (json.dumps(event, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
        if not self.started:
            self.handler.close_connection = True
            self.handler.send_response(HTTPStatus.OK)
            self.handler.send_header("Content-Type", f"{ASK_STREAM_TYPE}; charset=utf-8")
            self.handler.send_header("Cache-Control", "no-store")
            self.handler.send_header("Connection", "close")
            self.handler.send_header("X-Accel-Buffering", "no")
            self.handler.end_headers()
            self.started = True
        self.handler.wfile.write(line)
        self.handler.wfile.flush()

    def progress(self, stage, label):
        self.write({"type": "progress", "stage": stage, "label": label})


def handle(handler, method, path):
    actor = handler.require_user()
    if not actor:
        return True
    stream = None
    status = HTTPStatus.OK
    try:
        if path == SETTINGS_PATH:
            settings.require_admin(actor)
        body = None
        if method != "GET":
            length = handler.headers.get("Content-Length", "").strip()
            if length.isascii() and length.isdecimal() and (len(length) > 8 or int(length) > MAX_ASSISTANT_BODY):
                handler.close_connection = True
                handler.send_json({"error": "助手请求过大"}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                return True
            body = handler.read_json_body()
        if path in (ACCESS_PATH, SETTINGS_PATH):
            with connect_db() as conn:
                if method == "GET":
                    conn.execute("BEGIN")
                    result = settings.read_access(conn, actor) if path == ACCESS_PATH else settings.read(conn, actor)
                else:
                    result = settings.save(conn, actor, body)
        elif method == "GET":
            result = describe_catalog(actor)
        elif path == "/api/assistant/ask":
            if handler.headers.get("Accept", "").strip().lower() == ASK_STREAM_TYPE:
                stream = AskStream(handler)
            started = monotonic()
            result = ask(actor, body, refresh_actor=handler.current_user, progress=stream.progress if stream else None)
            request_id = getattr(handler, "_request_id", None)
            if isinstance(request_id, str) and request_id:
                result["requestId"] = request_id
                summary = result.get("summary", {})
                emit_event(
                    "assistant_answered",
                    requestId=request_id,
                    stage="clarification"
                    if "clarification" in result
                    else ("room_arrivals" if "arrivalContext" in result else summary.get("kind", "query")),
                    source=summary.get("source", ""),
                    durationMs=round((monotonic() - started) * 1000, 1),
                    category=result.get("evidence", {}).get("completeness", ""),
                    queryId=",".join(dict.fromkeys(item["dataset"] for item in result["results"])),
                )
        elif path == PAGE_PATH:
            result = query_page(actor, body)
        else:
            result = query_data(actor, body)
    except PermissionError as exc:
        result, status = {"error": str(exc)}, HTTPStatus.FORBIDDEN
    except StaleWriteError as exc:
        result, status = {"error": str(exc)}, HTTPStatus.CONFLICT
    except (settings.AssistantSettingsError, AssistantUnavailable) as exc:
        result, status = {"error": str(exc)}, HTTPStatus.SERVICE_UNAVAILABLE
    except AssistantModelError as exc:
        result, status = {"error": str(exc)}, HTTPStatus.BAD_GATEWAY
    except QueryLimitError as exc:
        result, status = {"error": str(exc)}, HTTPStatus.UNPROCESSABLE_ENTITY
    except PageExpired as exc:
        result, status = {"error": str(exc)}, HTTPStatus.GONE
    except QueryError as exc:
        result, status = {"error": str(exc)}, HTTPStatus.BAD_REQUEST
    except sqlite3.DatabaseError:
        result, status = {"error": "业务数据暂时无法读取"}, HTTPStatus.SERVICE_UNAVAILABLE
    if stream and status == HTTPStatus.OK:
        stream.write({"type": "answer", "answer": result})
    elif stream and stream.started:
        stream.write({"type": "error", "status": status, "message": result["error"]})
    elif status == HTTPStatus.OK:
        handler.send_json(result)
    else:
        handler.send_json(result, status)
    return True
