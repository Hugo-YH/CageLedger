"""HTTP adapters for the administrator's business data assistant."""

import sqlite3
from http import HTTPStatus

from server_app.domains.assistant_query.conversation import AssistantModelError, AssistantUnavailable, ask
from server_app.domains.assistant_query.model import QueryError, QueryLimitError
from server_app.domains.assistant_query.query import describe_catalog, query_data, require_admin

MAX_ASSISTANT_BODY = 64 * 1024


def handle(handler, method, path):
    actor = handler.require_user()
    if not actor:
        return True
    try:
        require_admin(actor)
        if method == "GET":
            result = describe_catalog(actor)
        else:
            length = handler.headers.get("Content-Length", "").strip()
            if length.isascii() and length.isdecimal() and (len(length) > 8 or int(length) > MAX_ASSISTANT_BODY):
                handler.close_connection = True
                handler.send_json({"error": "助手请求过大"}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                return True
            body = handler.read_json_body()
            result = (
                ask(actor, body, refresh_actor=handler.current_user)
                if path.endswith("/ask")
                else query_data(actor, body)
            )
        handler.send_json(result)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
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
