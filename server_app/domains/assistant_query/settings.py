"""Versioned administrator policy for the business data assistant."""

import json
from datetime import UTC, datetime, timedelta

from server_app.config import DEEPSEEK_API_KEY, DEEPSEEK_MODEL
from server_app.domains.administration.audit import audit_event, write_audit_events
from server_app.shared.concurrency import StaleWriteError, begin_write

from .model import QueryError

POLICY_FIELDS = {"enabled", "accessMode", "allowedUserIds"}
ALL_ADMINS = "all_admins"
SELECTED_ADMINS = "selected_admins"
ADMIN_REQUIRED = "仅系统管理员可使用或配置业务数据助手"


class AssistantSettingsError(RuntimeError):
    """A persisted policy could not be interpreted safely."""


def require_admin(actor):
    if (
        not isinstance(actor, dict)
        or not isinstance(actor.get("id"), str)
        or not actor["id"]
        or actor.get("role") != "admin"
        or not actor.get("active")
    ):
        raise PermissionError(ADMIN_REQUIRED)


def _current_admin(conn, actor):
    require_admin(actor)
    row = conn.execute(
        "SELECT id, username, display_name FROM users WHERE id = ? AND role = 'admin' AND active = 1",
        (actor["id"],),
    ).fetchone()
    if row is None:
        raise PermissionError(ADMIN_REQUIRED)
    return {"id": row["id"], "username": row["username"], "displayName": row["display_name"]}


def _policy(value):
    if not isinstance(value, dict) or value.keys() != POLICY_FIELDS:
        raise QueryError("请完整提供助手开关和授权配置")
    enabled, mode, ids = value["enabled"], value["accessMode"], value["allowedUserIds"]
    if type(enabled) is not bool or mode not in (ALL_ADMINS, SELECTED_ADMINS) or not isinstance(ids, list):
        raise QueryError("助手授权配置格式无效")
    if any(not isinstance(user_id, str) or not user_id.strip() or user_id != user_id.strip() for user_id in ids):
        raise QueryError("授权名单包含无效的账号 ID")
    if enabled and mode == SELECTED_ADMINS and not ids:
        raise QueryError("启用指定管理员模式时，请至少选择一名管理员")
    return {
        "enabled": enabled,
        "accessMode": mode,
        "allowedUserIds": sorted(set(ids)) if mode == SELECTED_ADMINS else [],
    }


def _unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate policy fields")
    return fields


def _read_policy(conn):
    row = conn.execute("SELECT settings_json, updated_at FROM assistant_settings WHERE id = 'default'").fetchone()
    if row is None:
        return {"enabled": True, "accessMode": ALL_ADMINS, "allowedUserIds": [], "updatedAt": None}
    try:
        stored = json.loads(row["settings_json"], object_pairs_hook=_unique_fields)
        item = _policy(stored)
        if item != stored or datetime.fromisoformat(row["updated_at"]).utcoffset() is None:
            raise ValueError("invalid policy or version")
        return {**item, "updatedAt": row["updated_at"]}
    except (ValueError, TypeError, RecursionError) as exc:
        raise AssistantSettingsError("助手权限配置暂时无法读取，请查看系统设置") from exc


def _can_use(item, user_id):
    return item["enabled"] and (item["accessMode"] == ALL_ADMINS or user_id in item["allowedUserIds"])


def require_access(conn, actor):
    admin = _current_admin(conn, actor)
    item = _read_policy(conn)
    if not item["enabled"]:
        raise PermissionError("业务数据助手已关闭")
    if not _can_use(item, admin["id"]):
        raise PermissionError("当前账号未获得业务数据助手使用授权")


def _response(admin, item):
    return {
        "item": item,
        "canUse": _can_use(item, admin["id"]),
        "model": {"configured": bool(DEEPSEEK_API_KEY), "name": DEEPSEEK_MODEL},
    }


def read(conn, actor):
    return _response(_current_admin(conn, actor), _read_policy(conn))


def save(conn, actor, body):
    require_admin(actor)
    if not isinstance(body, dict) or body.keys() != POLICY_FIELDS | {"expectedUpdatedAt"}:
        raise QueryError("请完整提供助手设置和当前配置版本")
    expected = body["expectedUpdatedAt"]
    if expected is not None and (not isinstance(expected, str) or not expected):
        raise QueryError("助手设置版本无效")
    desired = _policy({key: body[key] for key in POLICY_FIELDS})

    begin_write(conn)
    admin = _current_admin(conn, actor)
    before = _read_policy(conn)
    if expected != before["updatedAt"]:
        raise StaleWriteError("助手设置已被其他管理员修改，请刷新后重试")
    if body["allowedUserIds"]:
        eligible = {row["id"] for row in conn.execute("SELECT id FROM users WHERE role = 'admin' AND active = 1")}
        if not set(body["allowedUserIds"]).issubset(eligible):
            raise QueryError("授权名单包含已停用、已删除或已不是管理员的账号，请重新选择")
    if all(before[key] == desired[key] for key in POLICY_FIELDS):
        return _response(admin, before)

    now = datetime.now(UTC)
    if before["updatedAt"] is not None:
        previous = datetime.fromisoformat(before["updatedAt"])
        now = max(now, previous + timedelta(microseconds=1))
    after = {**desired, "updatedAt": now.isoformat()}
    conn.execute(
        """INSERT INTO assistant_settings(id, settings_json, updated_at) VALUES ('default', ?, ?)
           ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at""",
        (json.dumps(desired, ensure_ascii=False, separators=(",", ":")), after["updatedAt"]),
    )
    write_audit_events(
        conn,
        [
            audit_event(
                admin,
                "assistant_settings.updated",
                "assistant_settings",
                "default",
                f"{admin['displayName']} 更新业务数据助手设置",
                [],
                after["updatedAt"],
                before,
                after,
            )
        ],
    )
    return _response(admin, after)
