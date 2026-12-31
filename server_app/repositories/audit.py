from server_app.shared.audit_codec import MARKER, MIN_COMPRESSION_BYTES, AuditStorageError, encode_payload

from .audit_storage import audit_write, has_storage, insert_block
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
        if storage is None:
            storage = has_storage(conn)
        if not storage:
            conn.execute(_INSERT + f"VALUES ({_VALUES})", values)
            continue

        # Never dirty overflow pages just to replace them with the summary.
        # Encoding, the orphan guard and both writes share the caller's savepoint.
        block = None
        if (
            type(event) is not dict
            or MARKER in event
            or len(payload) >= MIN_COMPRESSION_BYTES
            or len(payload.encode()) >= MIN_COMPRESSION_BYTES
        ):
            block = encode_payload(event["id"], payload)
            if block:
                values = (*values[:-1], block["summary"])
        inserted = conn.execute(
            _INSERT + f"SELECT {_VALUES} WHERE NOT EXISTS (SELECT 1 FROM audit_event_payload_blocks WHERE event_id=?)",
            (*values, event["id"]),
        )
        if inserted.rowcount != 1:
            raise AuditStorageError("新审计记录已有冲突的压缩详情")
        if block:
            insert_block(conn, event["id"], block)
