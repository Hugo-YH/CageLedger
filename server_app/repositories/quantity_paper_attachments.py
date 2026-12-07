"""Persistence for one paper PDF per quantity sheet."""

import json


def stored_name(conn, sheet_id):
    row = conn.execute(
        "SELECT stored_name FROM quantity_sheet_paper_attachments WHERE sheet_id = ?", (sheet_id,)
    ).fetchone()
    return row["stored_name"] if row else None


def save_paper_attachment(conn, sheet_id, name, uploaded_at, uploaded_by):
    previous = stored_name(conn, sheet_id)
    conn.execute(
        """INSERT INTO quantity_sheet_paper_attachments (sheet_id, stored_name, uploaded_at, uploaded_by)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(sheet_id) DO UPDATE SET stored_name=excluded.stored_name,
                uploaded_at=excluded.uploaded_at, uploaded_by=excluded.uploaded_by""",
        (sheet_id, name, uploaded_at, uploaded_by),
    )
    return previous


def delete_paper_attachment(conn, sheet_id):
    return conn.execute("DELETE FROM quantity_sheet_paper_attachments WHERE sheet_id = ?", (sheet_id,)).rowcount == 1


def _attachment_rows(conn, scope, params):
    return conn.execute(
        f"""SELECT q.id, q.month, q.pi, q.iacuc, q.room_name,
                   json_extract(q.payload, '$.roomManager') AS room_manager, a.stored_name
            FROM quantity_sheet_paper_attachments a JOIN quantity_sheets q ON q.id=a.sheet_id
            WHERE {scope}
            ORDER BY q.iacuc, q.room_name, q.id""",
        params,
    ).fetchall()


def attachment_rows_for_sheets(conn, sheet_ids):
    if not sheet_ids:
        return []
    return _attachment_rows(conn, "q.id IN (SELECT value FROM json_each(?))", (json.dumps(list(sheet_ids)),))


def attachment_rows_for_scopes(conn, scopes):
    if not scopes:
        return []
    return _attachment_rows(
        conn,
        """(q.month, q.pi) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))""",
        (json.dumps(list(scopes), ensure_ascii=False),),
    )
