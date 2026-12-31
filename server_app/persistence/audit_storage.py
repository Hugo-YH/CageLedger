"""Create audit payload storage without rewriting historical records."""

from server_app.repositories.audit_storage import has_count_schema


def _ensure_count(conn):
    # The caller holds the schema writer. Initialise once, including legacy rows.
    ready = has_count_schema(conn)
    conn.execute("""CREATE TABLE IF NOT EXISTS audit_event_count (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        total INTEGER NOT NULL CHECK(typeof(total)='integer' AND total>=0))""")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS audit_count_insert AFTER INSERT ON audit_events
        BEGIN UPDATE audit_event_count SET total=total+1; END""")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS audit_count_delete AFTER DELETE ON audit_events
        BEGIN UPDATE audit_event_count SET total=total-1; END""")
    # REPLACE can silently delete a conflicting row with recursive_triggers off.
    # Discard the derived count on these exceptional paths. Reads then count the
    # source until the next schema check. A failed write rolls this back too.
    conn.execute("""CREATE TRIGGER IF NOT EXISTS audit_count_conflict BEFORE INSERT ON audit_events
        WHEN EXISTS (SELECT 1 FROM audit_events WHERE id=NEW.id OR rowid=NEW.rowid)
        BEGIN DELETE FROM audit_event_count; END""")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS audit_count_rekey BEFORE UPDATE ON audit_events
        WHEN NEW.id IS NOT OLD.id OR NEW.rowid<>OLD.rowid
        BEGIN DELETE FROM audit_event_count; END""")
    if not ready:
        conn.execute("DELETE FROM audit_event_count")
    if not conn.execute("SELECT 1 FROM audit_event_count").fetchone():
        conn.execute("INSERT INTO audit_event_count VALUES(1,(SELECT COUNT(*) FROM audit_events))")


def ensure_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS audit_event_payload_blocks (
        event_id TEXT PRIMARY KEY, codec TEXT NOT NULL, raw_bytes INTEGER NOT NULL,
        raw_sha256 TEXT NOT NULL, payload BLOB NOT NULL,
        FOREIGN KEY(event_id) REFERENCES audit_events(id) ON DELETE CASCADE)""")
    # Keep derived blocks in sync for older yuan/JSON writers and FK-off tools.
    conn.execute("""CREATE TRIGGER IF NOT EXISTS audit_payload_deleted AFTER DELETE ON audit_events
        BEGIN DELETE FROM audit_event_payload_blocks WHERE event_id=OLD.id; END""")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS audit_payload_replaced AFTER UPDATE OF payload ON audit_events
        BEGIN DELETE FROM audit_event_payload_blocks WHERE event_id=OLD.id; END""")
    _ensure_count(conn)
