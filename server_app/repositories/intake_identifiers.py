"""Indexed members of one reservation's identifier group; no inferred pairings."""

from server_app.shared.intake_identifiers import intake_identifier_key, intake_identifier_members


def members_available(conn):
    return (
        conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='intake_identifier_members'").fetchone()
        is not None
    )


def member_rows(batch):
    return [
        (batch["id"], kind, value, intake_identifier_key(value, batch=kind == "batchNo"))
        for kind, values in intake_identifier_members(batch).items()
        for value in values
    ]


def sync_members(conn, batch):
    if not members_available(conn):
        return
    desired = set(member_rows(batch))
    current = {
        tuple(row)
        for row in conn.execute(
            "SELECT batch_id,kind,value,value_key FROM intake_identifier_members WHERE batch_id=?", (batch["id"],)
        )
    }
    if desired == current:
        return
    conn.execute("DELETE FROM intake_identifier_members WHERE batch_id=?", (batch["id"],))
    conn.executemany(
        "INSERT INTO intake_identifier_members(batch_id,kind,value,value_key) VALUES(?,?,?,?)", sorted(desired)
    )


def member_options(conn, kind, where, params):
    if not where:
        # A canonical member occurs at most once per batch and kind (primary
        # key). Stop after the first 500 groups in menu order, then include
        # the blank option in the same limit. Check spelling in this snapshot.
        rows = conn.execute(
            """WITH codes AS (
                 SELECT im.value,count(*) AS count FROM intake_identifier_members im
                 WHERE im.kind=:kind AND im.value=im.value_key
                   AND EXISTS (SELECT 1 FROM intake_batches b WHERE b.id=im.batch_id)
                 GROUP BY im.value COLLATE NOCASE, im.value
                 ORDER BY im.value COLLATE NOCASE, im.value LIMIT 500
               ), options AS (
                 SELECT '' AS value,count(*) AS count FROM intake_batches b
                 WHERE NOT EXISTS (
                    SELECT 1 FROM intake_identifier_members im WHERE im.batch_id=b.id AND im.kind=:kind
                 ) HAVING count(*)>0
                 UNION ALL SELECT value,count FROM codes
               )
               SELECT value,count FROM options WHERE NOT EXISTS (
                 SELECT 1 FROM intake_identifier_members WHERE kind=:kind AND value<>value_key
               ) ORDER BY value COLLATE NOCASE LIMIT 500""",
            {"kind": kind},
        ).fetchall()
        if rows:
            return rows
    # The original GROUP BY value groups by stored spelling, but returns
    # value_key. Keep that distinction for normalized spellings and scopes.
    return conn.execute(
        "SELECT coalesce(im.value_key,'') AS value,count(DISTINCT intake_batches.id) AS count FROM intake_batches "
        "LEFT JOIN intake_identifier_members im ON im.batch_id=intake_batches.id AND im.kind=? "
        f"{where} GROUP BY im.value ORDER BY value COLLATE NOCASE LIMIT 500",
        (kind, *params),
    ).fetchall()


def member_filter(kind, values, *, alias="intake_batches"):
    keys = [intake_identifier_key(value, batch=kind == "batchNo") for value in values]
    return (
        f"EXISTS (SELECT 1 FROM intake_identifier_members im WHERE im.batch_id={alias}.id "
        f"AND im.kind=? AND im.value_key IN ({','.join('?' for _ in keys)}))",
        [kind, *keys],
    )
