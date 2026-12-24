from server_app.shared.audit_codec import MARKER, MIN_COMPRESSION_BYTES, AuditStorageError

from .audit_storage import audit_write, compact_event, has_storage
from .payload import dump_json

_INSERT = """INSERT INTO audit_events (
    id, actor_user_id, actor_username, actor_display_name, action,
    entity_type, entity_id, message, slot_ids, at, payload
) """
_VALUES = "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?"


def insert_audit_events(conn, events):
    with audit_write(conn):
        _insert_audit_events(conn, events)


def _insert_audit_events(conn, events):
    storage = None
    for event in events:
        payload = dump_json(event)
        values = (
            event["id"],
            event["actorUserId"],
            event["actorUsername"],
            event["actorDisplayName"],
            event["action"],
            event["entityType"],
            event["entityId"],
            event["message"],
            dump_json(event["slotIds"]),
            event["at"],
            payload,
        )
        # Ordinary login events stay inline. Check the orphan-block invariant
        # inside the INSERT without parsing the same small JSON a second time.
        if (
            type(event) is dict
            and MARKER not in event
            and len(payload) < MIN_COMPRESSION_BYTES
            and len(payload.encode()) < MIN_COMPRESSION_BYTES
        ):
            if storage is None:
                storage = has_storage(conn)
            if storage:
                inserted = conn.execute(
                    _INSERT + f"SELECT {_VALUES} WHERE NOT EXISTS "
                    "(SELECT 1 FROM audit_event_payload_blocks WHERE event_id=?)",
                    (*values, event["id"]),
                )
                if inserted.rowcount != 1:
                    raise AuditStorageError("新审计记录已有冲突的压缩详情")
                continue
        conn.execute(_INSERT + f"VALUES ({_VALUES})", values)
        compact_event(conn, event["id"], inserted_payload=payload)
