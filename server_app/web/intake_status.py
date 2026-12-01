from http import HTTPStatus

from server_app.domains.state.intake_commands import persist_intake_batch_status_reversal
from server_app.shared.concurrency import StaleWriteError
from server_app.web.router import HANDLED


def revert_intake_status_handler(handler, _params):
    actor = handler.require_user()
    if not actor:
        return HANDLED
    try:
        handler.send_json(persist_intake_batch_status_reversal(handler.read_json_body(), actor))
    except StaleWriteError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.CONFLICT)
    except PermissionError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.FORBIDDEN)
    except LookupError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.NOT_FOUND)
    except ValueError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
    return HANDLED
