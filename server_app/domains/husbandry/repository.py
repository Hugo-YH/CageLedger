"""All reads use the caller's snapshot, including pre-save conflict checks."""

import json
from collections import defaultdict

from server_app.repositories.intake_read_indexes import open_delivery_source, received_source


def initialize(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS husbandry_purchases(
        sheet_id TEXT NOT NULL REFERENCES quantity_sheets(id) ON DELETE CASCADE,
        row_id TEXT NOT NULL, source_id TEXT NOT NULL, batch_id TEXT NOT NULL,
        entered_on TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0),
        source_version TEXT NOT NULL, PRIMARY KEY(sheet_id,row_id))""")
    conn.execute("CREATE INDEX IF NOT EXISTS husbandry_source ON husbandry_purchases(source_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS husbandry_batch ON husbandry_purchases(batch_id)")
    conn.execute("""CREATE TABLE IF NOT EXISTS husbandry_isolation(
        id TEXT PRIMARY KEY, source_id TEXT NOT NULL, batch_id TEXT NOT NULL,
        event_day TEXT NOT NULL, kind TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0),
        notes TEXT NOT NULL, actor_id TEXT NOT NULL, created_at TEXT NOT NULL, source_version TEXT NOT NULL)""")
    conn.execute("CREATE INDEX IF NOT EXISTS isolation_batch ON husbandry_isolation(batch_id)")
    conn.execute("""CREATE TABLE IF NOT EXISTS husbandry_activation(
        id INTEGER PRIMARY KEY CHECK(id=1), start_date TEXT NOT NULL)""")
    conn.execute("INSERT OR IGNORE INTO husbandry_activation VALUES(1,date('now','+8 hours'))")


def activated(conn):
    return conn.execute("SELECT start_date FROM husbandry_activation WHERE id=1").fetchone()[0]


def rooms(conn):
    return {
        r["id"]: {**json.loads(r["payload"]), "id": r["id"], "name": r["name"]}
        for r in conn.execute("SELECT id,name,payload FROM rooms")
    }


def sheet_payloads(conn, start, end):
    for row in conn.execute(
        "SELECT payload FROM quantity_sheets WHERE month BETWEEN ? AND ? ORDER BY month,room_id,iacuc,id", (start, end)
    ):
        yield row[0]


def sheets(conn, start, end):
    return map(json.loads, sheet_payloads(conn, start, end))


def monthly_quantity_sheets(conn, month):
    """Keep saved sheets with missing rooms, including transfer placeholders."""
    rows = conn.execute(
        """SELECT q.id, q.room_id, q.room_name, q.payload, r.name AS current_name,
                  json_extract(r.payload, '$.facility') AS facility,
                  CASE WHEN json_type(r.payload, '$.area') = 'text'
                       THEN json_extract(r.payload, '$.area') ELSE r.area END AS area,
                  json_extract(r.payload, '$.defaultSpecies') AS defaultSpecies,
                  json_extract(r.payload, '$.defaultBillingItem') AS defaultBillingItem,
                  json_extract(r.payload, '$.billingProfileConfirmed') AS billingProfileConfirmed
           FROM quantity_sheets q LEFT JOIN rooms r ON r.id = q.room_id
           WHERE q.month = ?""",
        (month,),
    )

    # The caller needs every row for transfer mirrors. Sort references to
    # those same rows instead of copying every payload into a temp B-tree.
    # Match SQLite BINARY order for nullable TEXT columns and legacy BLOBs.
    def text_order(value):
        return value is not None, isinstance(value, bytes), value

    return sorted(rows, key=lambda row: (text_order(row["room_id"]), text_order(row["id"])))


def matches(conn, month, room_id):
    return conn.execute("SELECT id,iacuc FROM quantity_sheets WHERE month=? AND room_id=?", (month, room_id))


def batches(conn, iacuc="", *, include_open=False):
    source, fields = received_source(conn)
    sql = f"""SELECT b.id,b.batch_no,b.iacuc,b.pi,b.quantity,b.room_name,b.updated_at,
        json_extract({fields},'$[1]') species, json_extract({fields},'$[0]') receipts,
        r.source_batch_version, r.updated_at registered, json_extract(r.payload,'$.lines') entries, 0 incomplete
        FROM {source} LEFT JOIN reception_registrations r ON b.id=r.batch_id
        WHERE b.status='received' AND coalesce(json_extract({fields},'$[2]'),'housing')<>'direct_sampling'"""
    if iacuc:
        sql += " AND instr(upper(b.iacuc),?)>0"
    if include_open and not iacuc:
        # In-progress quantity rounds belong to the physical delivery log only.
        # The completed branch keeps its covering index. Never fetch card arrays.
        sql += f""" UNION ALL
            SELECT id,batch_no,iacuc,pi,quantity,room_name,updated_at,
                json_extract(payload,'$.species'), json_extract(payload,'$.receipts'), NULL,NULL,NULL,1
            FROM {open_delivery_source(conn)}"""
    return conn.execute(sql + " ORDER BY 1", (iacuc,) if iacuc else ())


def task_groups(conn, iacuc):
    groups = defaultdict(list)
    sql = """SELECT t.source_batch_id,t.source_receipt_id,t.target_room_id,t.actual_move_in_date,t.status
           FROM placement_tasks t JOIN intake_batches b ON b.id=t.source_batch_id
           WHERE b.status='received' AND t.status<>'cancelled'"""
    for r in conn.execute(sql + (" AND instr(upper(b.iacuc),?)>0" if iacuc else ""), (iacuc,) if iacuc else ()):
        groups[(r[0], r[1])].append(tuple(r)[2:])
    return groups


def movements(conn, exclude=""):
    groups = defaultdict(list)
    for r in conn.execute(
        """SELECT source_id, entered_on, quantity, '购入', source_version,sheet_id,row_id
        FROM husbandry_purchases WHERE sheet_id<>?
        UNION ALL SELECT source_id,event_day,quantity,kind,source_version,'',id
        FROM husbandry_isolation ORDER BY 2,6 DESC,7""",
        (exclude,),
    ):
        groups[r[0]].append(dict(date=r[1], quantity=r[2], kind=r[3], version=r[4], sheetId=r[5], rowId=r[6]))
    return groups


def replace_links(conn, sheet):
    conn.execute("DELETE FROM husbandry_purchases WHERE sheet_id=?", (sheet["id"],))
    conn.executemany(
        """INSERT INTO husbandry_purchases
        (sheet_id,row_id,source_id,batch_id,entered_on,quantity,source_version) VALUES(?,?,?,?,?,?,?)""",
        [
            (sheet["id"], row["id"], link["sourceId"], link["batchId"], row["date"], row["addedCount"], link["version"])
            for row in sheet["rows"]
            if (link := row.get("purchase"))
        ],
    )


def has_links(conn, batch_id):
    return (
        conn.execute(
            """SELECT 1 FROM husbandry_purchases WHERE batch_id=?
        UNION ALL SELECT 1 FROM husbandry_isolation WHERE batch_id=? LIMIT 1""",
            (batch_id, batch_id),
        ).fetchone()
        is not None
    )


def record_event(conn, event):
    conn.execute(
        """INSERT INTO husbandry_isolation(id,source_id,batch_id,event_day,kind,quantity,notes,actor_id,created_at,source_version)
                    VALUES(:id,:sourceId,:batchId,:date,:kind,:quantity,:notes,:actorId,:at,:version)""",
        event,
    )
