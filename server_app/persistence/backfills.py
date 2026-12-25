import json

from server_app.repositories.payload import dump_json
from server_app.repositories.read_indexes import STAFF_INDEX, STAFF_PENDING, STAFF_WHITESPACE, index_hint
from server_app.shared import clean_text


def ensure_animal_inspection_finding_location_schema(conn):
    table_exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'animal_inspection_findings'"
    ).fetchone()
    if table_exists is None:
        return
    columns = {row[1] for row in conn.execute("PRAGMA table_info(animal_inspection_findings)")}
    for column, column_type in {"rack_hint": "TEXT", "cage_number": "TEXT"}.items():
        if column not in columns:
            conn.execute(f"ALTER TABLE animal_inspection_findings ADD COLUMN {column} {column_type}")


def ensure_users_phone_column(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    if "phone" not in columns:
        conn.execute("ALTER TABLE users ADD COLUMN phone TEXT")


def ensure_users_billing_lock_column(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    if "billing_lock_allowed" not in columns:
        conn.execute("ALTER TABLE users ADD COLUMN billing_lock_allowed INTEGER NOT NULL DEFAULT 0")
    conn.execute("UPDATE users SET billing_lock_allowed = 1 WHERE role = 'admin' AND billing_lock_allowed = 0")


def backfill_billing_candidate_snapshot_iacucs(conn):
    rows = conn.execute("SELECT source_type, month, pi, iacucs_json FROM billing_candidate_snapshots").fetchall()
    for row in rows:
        try:
            iacucs = json.loads(row["iacucs_json"] or "[]")
        except (TypeError, ValueError):
            iacucs = []
        conn.executemany(
            """
            INSERT OR IGNORE INTO billing_candidate_snapshot_iacucs (source_type, month, pi, iacuc)
            VALUES (?, ?, ?, ?)
            """,
            [(row["source_type"], row["month"], row["pi"], clean_text(iacuc)) for iacuc in iacucs if clean_text(iacuc)],
        )


def _staff_scope(conn, column, keys):
    encoded = json.dumps(sorted(keys))
    # A normalized identifier without spaces cannot contain inner whitespace.
    # Legacy identifiers with spaces also need clean_text's inner folding.
    if any(" " in key for key in keys):
        conn.create_function("cageledger_staff_text", 1, clean_text, deterministic=True)
        return f"cageledger_staff_text({column}) IN (SELECT value FROM json_each(?))", (encoded,)
    return f"trim(COALESCE({column},''),?) IN (SELECT value FROM json_each(?))", (STAFF_WHITESPACE, encoded)


def backfill_quantity_sheet_staff(conn, room_ids=None):
    ensure_animal_inspection_finding_location_schema(conn)
    room_filter = {clean_text(item) for item in (room_ids or []) if clean_text(item)}
    clause, values = _staff_scope(conn, "room_id", room_filter) if room_filter else ("", ())
    hint = index_hint(conn, STAFF_INDEX)
    if hint:
        clause = f"({STAFF_PENDING})" + (f" AND {clause}" if clause else "")
    where = " WHERE " + clause if clause else ""
    rows = conn.execute(
        "SELECT id, room_id, room_name, manager, payload FROM quantity_sheets" + hint + where + " ORDER BY rowid",
        values,
    ).fetchall()
    if not rows:
        return 0
    entries = [(row, json.loads(row["payload"])) for row in rows]
    rooms_by_id, rooms_by_name = {}, {}
    if any(not clean_text(item.get("roomManager", "")) for _, item in entries):
        for row in conn.execute("SELECT id, name, payload FROM rooms ORDER BY rowid"):
            payload = json.loads(row["payload"])
            room_manager = clean_text(payload.get("roomManager", ""))
            room_id, room_name = clean_text(row["id"]), clean_text(row["name"])
            rooms_by_id[room_id] = room_manager
            if room_name and room_name not in rooms_by_name:
                rooms_by_name[room_name] = room_manager

    missing = {
        clean_text(row["id"]) for row, item in entries if not clean_text(item.get("manager", "") or row["manager"])
    }
    audit_actor_by_sheet = {}
    if missing:
        clause, values = _staff_scope(conn, "entity_id", missing)
        for row in conn.execute(
            """SELECT entity_id, actor_display_name FROM audit_events
            WHERE entity_type = 'quantity_sheet' AND COALESCE(actor_display_name, '') <> ''
            AND """
            + clause
            + " ORDER BY at DESC, rowid DESC",
            values,
        ):
            sheet_id = clean_text(row["entity_id"])
            if sheet_id and sheet_id not in audit_actor_by_sheet:
                audit_actor_by_sheet[sheet_id] = clean_text(row["actor_display_name"])

    updated = 0
    for row, payload in entries:
        room_id = clean_text(row["room_id"])
        registration_staff = clean_text(payload.get("manager", "") or row["manager"])
        if not registration_staff:
            registration_staff = audit_actor_by_sheet.get(clean_text(row["id"]), "")
        room_manager = clean_text(payload.get("roomManager", ""))
        if not room_manager:
            room_manager = rooms_by_id.get(room_id, "") or rooms_by_name.get(clean_text(row["room_name"]), "")
        if payload.get("manager", "") == registration_staff and payload.get("roomManager", "") == room_manager:
            continue
        payload["manager"] = registration_staff
        payload["roomManager"] = room_manager
        conn.execute(
            "UPDATE quantity_sheets SET manager = ?, payload = ? WHERE id = ?",
            (registration_staff, dump_json(payload), row["id"]),
        )
        updated += 1
    return updated
