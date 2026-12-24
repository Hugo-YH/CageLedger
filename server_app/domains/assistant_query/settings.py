"""Versioned account access policy for the business data assistant."""

import json
from datetime import UTC, datetime, timedelta

from server_app.config import DEEPSEEK_API_KEY, DEEPSEEK_MODEL
from server_app.domains.administration.audit import audit_event, write_audit_events
from server_app.shared.concurrency import StaleWriteError, begin_write

from .model import QueryError, ReadAccess

POLICY_FIELDS = {"enabled", "accessMode", "allowedUserIds"}
DATA_SCOPE_FIELD = "allowAllData"
ALL_ADMINS = "all_admins"
SELECTED_ADMINS = "selected_admins"
ALL_USERS = "all_users"
SELECTED_USERS = "selected_users"
ADMIN_MODES = {ALL_ADMINS, SELECTED_ADMINS}
SELECTED_MODES = {SELECTED_ADMINS, SELECTED_USERS}
ACCESS_MODES = ADMIN_MODES | {ALL_USERS, SELECTED_USERS}
ADMIN_REQUIRED = "仅系统管理员可配置业务数据助手"
ACCOUNT_REQUIRED = "当前账号无效或已停用"


class AssistantSettingsError(RuntimeError):
    """A persisted policy could not be interpreted safely."""


def require_account(actor):
    if (
        not isinstance(actor, dict)
        or not isinstance(actor.get("id"), str)
        or not actor["id"]
        or not actor.get("active")
    ):
        raise PermissionError(ACCOUNT_REQUIRED)


def require_admin(actor):
    require_account(actor)
    if actor.get("role") != "admin":
        raise PermissionError(ADMIN_REQUIRED)


def _current_account(conn, actor):
    require_account(actor)
    row = conn.execute(
        "SELECT id, username, display_name, role, room_ids, billing_lock_allowed FROM users WHERE id = ? AND active = 1",
        (actor["id"],),
    ).fetchone()
    if row is None:
        raise PermissionError(ACCOUNT_REQUIRED)
    return {
        "id": row["id"],
        "username": row["username"],
        "displayName": row["display_name"],
        "role": row["role"],
        "roomIds": row["room_ids"],
        "billingAllowed": bool(row["billing_lock_allowed"]),
    }


def _current_admin(conn, actor):
    require_admin(actor)
    account = _current_account(conn, actor)
    if account["role"] != "admin":
        raise PermissionError(ADMIN_REQUIRED)
    return account


def _policy(value):
    if not isinstance(value, dict) or not POLICY_FIELDS <= value.keys() <= POLICY_FIELDS | {DATA_SCOPE_FIELD}:
        raise QueryError("请完整提供助手开关和授权配置")
    enabled, mode, ids = value["enabled"], value["accessMode"], value["allowedUserIds"]
    if type(enabled) is not bool or not isinstance(mode, str) or mode not in ACCESS_MODES or not isinstance(ids, list):
        raise QueryError("助手授权配置格式无效")
    if any(not isinstance(user_id, str) or not user_id.strip() or user_id != user_id.strip() for user_id in ids):
        raise QueryError("授权名单包含无效的账号 ID")
    if enabled and mode in SELECTED_MODES and not ids:
        raise QueryError("启用指定账号模式时，请至少选择一个账号")
    allow_all_data = value.get(DATA_SCOPE_FIELD, True)
    if not isinstance(allow_all_data, bool):
        raise QueryError("助手数据范围开关格式无效")
    return {
        "enabled": enabled,
        "accessMode": mode,
        "allowedUserIds": sorted(set(ids)) if mode in SELECTED_MODES else [],
        DATA_SCOPE_FIELD: allow_all_data,
    }


def _unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate policy fields")
    return fields


def _read_policy(conn):
    row = conn.execute("SELECT settings_json, updated_at FROM assistant_settings WHERE id = 'default'").fetchone()
    return _decode_policy(row)


def _decode_policy(row):
    if row is None:
        return {
            "enabled": True,
            "accessMode": ALL_USERS,
            "allowedUserIds": [],
            DATA_SCOPE_FIELD: True,
            "updatedAt": None,
        }
    try:
        stored = json.loads(row["settings_json"], object_pairs_hook=_unique_fields)
        item = _policy(stored)
        if (
            any(item[key] != value for key, value in stored.items())
            or datetime.fromisoformat(row["updated_at"]).utcoffset() is None
        ):
            raise ValueError("invalid policy or version")
        return {**item, "updatedAt": row["updated_at"]}
    except (ValueError, TypeError, RecursionError) as exc:
        raise AssistantSettingsError("助手权限配置暂时无法读取，请查看系统设置") from exc


def _can_use(item, account):
    mode = item["accessMode"]
    return (
        item["enabled"]
        and (mode not in ADMIN_MODES or account["role"] == "admin")
        and (mode not in SELECTED_MODES or account["id"] in item["allowedUserIds"])
    )


def _restricted(item, account):
    return account["role"] != "admin" and not item[DATA_SCOPE_FIELD]


def read_access(conn, actor):
    require_account(actor)
    # Fetch the current active role and its policy in one read. A missing
    # default row and an invalid stored policy have different meanings.
    account = conn.execute(
        """SELECT u.id,u.role,s.id AS policy_id,s.settings_json,s.updated_at
           FROM users u LEFT JOIN assistant_settings s ON s.id='default'
           WHERE u.id=? AND u.active=1""",
        (actor["id"],),
    ).fetchone()
    if account is None:
        raise PermissionError(ACCOUNT_REQUIRED)
    item = _decode_policy(account if account["policy_id"] is not None else None)
    return {"canUse": _can_use(item, account), "dataScope": "authorized" if _restricted(item, account) else "all"}


def require_access(conn, actor):
    account = _current_account(conn, actor)
    item = _read_policy(conn)
    if not item["enabled"]:
        raise PermissionError("业务数据助手已关闭")
    if not _can_use(item, account):
        raise PermissionError("当前账号未获得业务数据助手使用授权")
    if not _restricted(item, account):
        return ReadAccess(account["id"], None, True)
    try:
        room_ids = json.loads(account["roomIds"])
    except (TypeError, ValueError):
        room_ids = []
    permitted_rooms = (
        frozenset(item.strip() for item in room_ids if isinstance(item, str) and item.strip())
        if isinstance(room_ids, list)
        else frozenset()
    )
    return ReadAccess(account["id"], permitted_rooms, account["billingAllowed"])


def _response(admin, item):
    return {
        "item": item,
        "canUse": _can_use(item, admin),
        "model": {"configured": bool(DEEPSEEK_API_KEY), "name": DEEPSEEK_MODEL},
    }


def read(conn, actor):
    return _response(_current_admin(conn, actor), _read_policy(conn))


def save(conn, actor, body):
    require_admin(actor)
    required = POLICY_FIELDS | {"expectedUpdatedAt"}
    if not isinstance(body, dict) or not required <= body.keys() <= required | {DATA_SCOPE_FIELD}:
        raise QueryError("请完整提供助手设置和当前配置版本")
    expected = body["expectedUpdatedAt"]
    if expected is not None and (not isinstance(expected, str) or not expected):
        raise QueryError("助手设置版本无效")
    desired = _policy({key: value for key, value in body.items() if key != "expectedUpdatedAt"})

    begin_write(conn)
    admin = _current_admin(conn, actor)
    before = _read_policy(conn)
    if expected != before["updatedAt"]:
        raise StaleWriteError("助手设置已被其他管理员修改，请刷新后重试")
    if DATA_SCOPE_FIELD not in body:
        desired[DATA_SCOPE_FIELD] = before[DATA_SCOPE_FIELD]
    if body["allowedUserIds"]:
        role = " AND role = 'admin'" if desired["accessMode"] in ADMIN_MODES else ""
        eligible = {row["id"] for row in conn.execute("SELECT id FROM users WHERE active = 1" + role)}
        if not set(body["allowedUserIds"]).issubset(eligible):
            raise QueryError("授权名单包含已停用、已删除或不符合当前模式的账号，请重新选择")
    if all(before[key] == value for key, value in desired.items()):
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
