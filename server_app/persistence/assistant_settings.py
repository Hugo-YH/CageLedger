"""Independent assistant policy and its optimistic concurrency version."""


def ensure_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS assistant_settings (
        id TEXT PRIMARY KEY CHECK(id = 'default'),
        settings_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""")
