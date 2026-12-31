"""Compatibility readers and transactional conversion of business audit JSON."""

import json
from contextlib import contextmanager

from server_app.shared.audit_codec import MARKER, AuditStorageError, decode_with_summary, encode_payload


@contextmanager
def audit_write(conn):
    if not conn.in_transaction:
        conn.execute("BEGIN")
    conn.execute("SAVEPOINT audit_payload_storage")
    try:
        yield
    except BaseException:
        conn.execute("ROLLBACK TO audit_payload_storage")
        conn.execute("RELEASE audit_payload_storage")
        raise
    else:
        conn.execute("RELEASE audit_payload_storage")


def has_storage(conn):
    return bool(
        conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit_event_payload_blocks'").fetchone()
    )


def has_count_schema(conn):
    return (
        conn.execute("""SELECT count(*) FROM sqlite_schema
        WHERE (type='table' AND name='audit_event_count')
           OR (type='trigger' AND tbl_name='audit_events'
               AND name IN ('audit_count_insert','audit_count_delete','audit_count_conflict','audit_count_rekey'))
        """).fetchone()[0]
        == 5
    )


def list_total(conn, where_clause, params):
    if not where_clause and has_count_schema(conn):
        row = conn.execute("SELECT total FROM audit_event_count WHERE singleton=1").fetchone()
        if row is not None:
            return row[0]
    return conn.execute(f"SELECT COUNT(*) FROM audit_events{where_clause}", params).fetchone()[0]


def _blocks_for_rows(conn, rows):
    blocks = {}
    if rows and has_storage(conn):
        ids = [row[0] for row in rows]
        for offset in range(0, len(ids), 400):
            batch = ids[offset : offset + 400]
            for row in conn.execute(
                f"SELECT event_id,codec,raw_bytes,raw_sha256,payload FROM audit_event_payload_blocks WHERE event_id IN ({','.join('?' for _ in batch)})",
                batch,
            ):
                blocks[row[0]] = dict(zip(("codec", "raw_bytes", "raw_sha256", "payload"), row[1:], strict=True))
    return blocks


def payloads_for_rows(conn, rows):
    rows = list(rows)
    blocks = _blocks_for_rows(conn, rows)
    result = []
    for identity, stored in rows:
        if identity in blocks:
            payload, summary = decode_with_summary(identity, blocks[identity])
            if summary != stored:
                raise AuditStorageError("审计摘要与压缩详情不一致")
        else:
            payload = stored
            if MARKER in json.loads(stored):
                raise AuditStorageError("审计详情压缩块缺失")
        result.append(payload)
    return result


def _summary_page(conn, where_clause, params, limit, offset):
    order = "ORDER BY at DESC,rowid DESC LIMIT ? OFFSET ?"
    values = (*params, limit, offset)
    # A LEFT JOIN before OFFSET probes the block index for every skipped
    # event. Page first and reuse the bounded detail loader on later pages.
    if offset or not has_storage(conn):
        rows = conn.execute(f"SELECT id,payload FROM audit_events{where_clause} {order}", values).fetchall()
        blocks = _blocks_for_rows(conn, rows) if offset else {}
        for identity, stored in rows:
            yield identity, stored, blocks.get(identity)
        return

    rows = conn.execute(
        f"""SELECT e.id,e.payload,d.event_id,d.codec,d.raw_bytes,d.raw_sha256,d.payload
            FROM audit_events e LEFT JOIN audit_event_payload_blocks d ON d.event_id=e.id{where_clause}
            ORDER BY e.at DESC,e.rowid DESC LIMIT ? OFFSET ?""",
        values,
    ).fetchall()
    for row in rows:
        block = None
        if row[2] is not None:
            block = dict(zip(("codec", "raw_bytes", "raw_sha256", "payload"), row[3:], strict=True))
        yield row[0], row[1], block


def list_summaries(conn, where_clause, params, limit, offset):
    """Validate all stored inputs before reusing a bounded projection."""
    from . import audit_list_cache as cache

    result = []
    for identity, stored, block in _summary_page(conn, where_clause, params, limit, offset):
        key = cache.fingerprint(identity, stored, block)
        item = cache.get(key)
        if item is None:
            if block is not None:
                _, summary = decode_with_summary(identity, block)
                if summary != stored:
                    raise AuditStorageError("审计摘要与压缩详情不一致")
                item = json.loads(stored)
                del item[MARKER]
            else:
                item = json.loads(stored)
                if MARKER in item:
                    raise AuditStorageError("审计详情压缩块缺失")
                for field in ("before", "after"):
                    value = item.get(field)
                    if isinstance(value, dict):
                        item[field] = {"truncated": True, "entityKeys": sorted(value.keys())}
                    elif isinstance(value, list):
                        item[field] = {"truncated": True, "count": len(value)}
            cache.put(key, item)
        result.append(item)
    return result


def read_payload(conn, identity):
    row = conn.execute("SELECT id,payload FROM audit_events WHERE id=?", (identity,)).fetchone()
    if not row:
        raise LookupError("审计记录不存在")
    return payloads_for_rows(conn, [row])[0]


def insert_block(conn, identity, block):
    conn.execute(
        "INSERT INTO audit_event_payload_blocks(event_id,codec,raw_bytes,raw_sha256,payload) VALUES (?,?,?,?,?)",
        (identity, block["codec"], block["raw_bytes"], block["raw_sha256"], block["payload"]),
    )


def compact_event(conn, identity):
    if not has_storage(conn):
        return False
    payload = read_payload(conn, identity)
    if conn.execute("SELECT 1 FROM audit_event_payload_blocks WHERE event_id=?", (identity,)).fetchone():
        return False
    block = encode_payload(identity, payload)
    if not block:
        return False
    with audit_write(conn):
        conn.execute("UPDATE audit_events SET payload=? WHERE id=?", (block["summary"], identity))
        insert_block(conn, identity, block)
    return True


def expand_event(conn, identity):
    payload = read_payload(conn, identity)
    if (
        not has_storage(conn)
        or not conn.execute("SELECT 1 FROM audit_event_payload_blocks WHERE event_id=?", (identity,)).fetchone()
    ):
        return False
    with audit_write(conn):
        conn.execute("UPDATE audit_events SET payload=? WHERE id=?", (payload, identity))
        conn.execute("DELETE FROM audit_event_payload_blocks WHERE event_id=?", (identity,))
    return True
