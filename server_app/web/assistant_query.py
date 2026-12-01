"""HTTP adapters for the administrator's business data assistant."""

import sqlite3
from http import HTTPStatus

from server_app.db import connect_db
from server_app.domains.assistant_query import settings
from server_app.domains.assistant_query.conversation import AssistantModelError, AssistantUnavailable, ask
from server_app.domains.assistant_query.model import QueryError, QueryLimitError
from server_app.domains.assistant_query.query import describe_catalog, query_data
from server_app.shared.concurrency import StaleWriteError

MAX_ASSISTANT_BODY = 64 * 1024
SETTINGS_PATH = "/api/assistant/settings"


def handle(handler, method, path):
    actor = handler.require_user()
    if not actor:
        return True
    try:
        settings.require_admin(actor)
        body = None
        if method != "GET":
            length = handler.headers.get("Content-Length", "").strip()
            if length.isascii() and length.isdecimal() and (len(length) > 8 or int(length) > MAX_ASSISTANT_BODY):
                handler.close_connection = True
                handler.send_json({"error": "助手请求过大"}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                return True
            body = handler.read_json_body()
        if path == SETTINGS_PATH:
            with connect_db() as conn:
                if method == "GET":
                    conn.execute("BEGIN")
                    result = settings.read(conn, actor)
                else:
                    result = settings.save(conn, actor, body)
        elif method == "GET":
            result = describe_catalog(actor)
        else:
            result = (
                ask(actor, body, refresh_actor=handler.current_user)
                if path.endswith("/ask")
                else query_data(actor, body)
            )
        handler.send_json(result)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
    except StaleWriteError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.CONFLICT)
    except settings.AssistantSettingsError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.SERVICE_UNAVAILABLE)
    except AssistantUnavailable as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.SERVICE_UNAVAILABLE)
    except AssistantModelError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_GATEWAY)
    except QueryLimitError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.UNPROCESSABLE_ENTITY)
    except QueryError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
    except sqlite3.DatabaseError:
        handler.send_json({"error": "业务数据暂时无法读取"}, HTTPStatus.SERVICE_UNAVAILABLE)
    return True
