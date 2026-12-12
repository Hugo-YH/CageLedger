"""Optional feature configuration in authenticated session responses."""

import sqlite3

from server_app.domains.assistant_query import settings
from server_app.runtime_logging import log_stage

from .service import read


def session_payload(conn, user, include_features, *, include_assistant=False):
    payload = {"user": user}
    if user and include_features:
        try:
            with log_stage("workspace", "features", component="auth", slow_only=True):
                payload["features"] = read(conn, user)
        except (ValueError, TypeError, KeyError, sqlite3.Error):
            # Authentication remains usable; the standalone configuration endpoint
            # reports the original failure and never substitutes enabled defaults.
            pass
    if user and include_assistant:
        try:
            with log_stage("workspace", "assistant_access", component="auth", slow_only=True):
                payload["assistantAccess"] = settings.read_access(conn, user)
        except (settings.AssistantSettingsError, PermissionError, sqlite3.Error):
            # A failed policy read must revoke the UI grant without breaking login.
            payload["assistantAccess"] = None
    return payload
