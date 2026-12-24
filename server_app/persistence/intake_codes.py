"""Rebuildable QR lookups. Raw writers only need SQLite, not application functions."""

from server_app.domains.intake.rules import reservation_code
from server_app.repositories.intake_codes import SOURCES, refresh_codes

_FIELDS = {
    "batch": "'$.id','$.cards'",
    "task": "'$.sourceBatchId','$.qrId'",
    "occupancy": "'$.placementTaskId','$.qrId'",
}


def ensure_schema(conn):
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")
    existing = {
        row[0]
        for row in conn.execute(
            "SELECT name FROM sqlite_schema WHERE name GLOB 'intake_code_*' AND type IN ('table','trigger')"
        )
    }
    rebuild = not {"intake_code_index", "intake_code_dirty"} <= existing
    # Preserve rowids for the offline archive inventory. link has no type affinity.
    # Payload relationships compare JSON values,
    # so the string "1" must not accidentally become the number 1.
    conn.execute("""CREATE TABLE IF NOT EXISTS intake_code_index (
        origin TEXT NOT NULL, record_id TEXT NOT NULL, code TEXT NOT NULL,
        sequence INTEGER, link, PRIMARY KEY (origin,record_id,code)
    )""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_intake_code_value ON intake_code_index(code)")
    conn.execute("""CREATE INDEX IF NOT EXISTS idx_intake_code_sequence ON intake_code_index(sequence)
        WHERE sequence IS NOT NULL""")
    conn.execute("""CREATE TABLE IF NOT EXISTS intake_code_dirty (
        origin TEXT NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY (origin,record_id)
    )""")
    for origin, table in SOURCES.items():
        clear = f"""
            DELETE FROM intake_code_index WHERE origin='{origin}' AND record_id=OLD.id;
            DELETE FROM intake_code_dirty WHERE origin='{origin}' AND record_id=OLD.id;
        """
        mark = f"""INSERT INTO intake_code_dirty(origin,record_id)
            VALUES ('{origin}',NEW.id) ON CONFLICT DO NOTHING;"""
        # Notes, receipt dates, and status-only edits cannot affect reservations.
        fields = _FIELDS[origin]
        changed = f""" WHEN NEW.id IS NOT OLD.id OR CASE
            WHEN typeof(OLD.payload)='text' AND typeof(NEW.payload)='text'
            AND json_valid(OLD.payload) AND json_valid(NEW.payload)
            THEN json_extract(OLD.payload,{fields}) IS NOT json_extract(NEW.payload,{fields})
            ELSE 1 END"""
        for name, event, condition, body in (
            ("insert", "INSERT", "", mark),
            ("update", "UPDATE OF id,payload", changed, mark),
            ("rename", "UPDATE OF id", " WHEN NEW.id IS NOT OLD.id", clear),
            ("delete", "DELETE", "", clear),
        ):
            trigger = f"intake_code_{origin}_{name}"
            rebuild |= trigger not in existing
            conn.execute(f"CREATE TRIGGER IF NOT EXISTS {trigger} AFTER {event} ON {table}{condition} BEGIN {body} END")
    if rebuild:
        # Also recover if an old migration recreated a source table and dropped its triggers.
        conn.execute("DELETE FROM intake_code_index")
        conn.execute("DELETE FROM intake_code_dirty")
        for origin, table in SOURCES.items():
            conn.execute(f"INSERT INTO intake_code_dirty SELECT ?,id FROM {table}", (origin,))
    refresh_codes(conn, reservation_code)
