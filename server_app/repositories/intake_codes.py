"""Transaction-bound lookups for retained codes and the short-code sequence."""

import json

from server_app.runtime_logging import log_stage

SOURCES = {"batch": "intake_batches", "task": "placement_tasks", "occupancy": "occupancies"}
_LINKS = {"batch": "id", "task": "sourceBatchId", "occupancy": "placementTaskId"}


def _changed_codes(conn, origin, normalize):
    # Match the original JSON1 projection, including cards with non-object entries.
    table = SOURCES[origin]
    dirty = "s.id IN (SELECT record_id FROM intake_code_dirty WHERE origin=?)"
    # Legacy UTF-16/32 originals are valid input for the business JSON reader,
    # but SQLite's JSON1 extension cannot walk those bytes.
    for identity, raw in conn.execute(
        f"SELECT s.id,s.payload FROM {table} s WHERE {dirty} AND typeof(s.payload)='blob'", (origin,)
    ):
        source = json.loads(raw)
        if not isinstance(source, dict):
            continue
        link = source.get(_LINKS[origin])
        if link is None:
            link = ""
        elif isinstance(link, list | dict):
            link = json.dumps(link, ensure_ascii=False, separators=(",", ":"))
        cards = source.get("cards") if origin == "batch" else [source]
        if not isinstance(cards, list):
            continue
        for card in cards:
            if isinstance(card, dict) and (normalized := normalize(card.get("qrId"))):
                yield origin, identity, *normalized, link
    join, code = "", "json_extract(s.payload,'$.qrId')"
    if origin == "batch":
        join = "CROSS JOIN json_each(s.payload,'$.cards') AS card"
        code = "CASE WHEN card.type='object' THEN json_extract(card.value,'$.qrId') END"
    rows = conn.execute(
        f"""SELECT s.id, coalesce(json_extract(s.payload,'$.{_LINKS[origin]}'),''), {code}
            FROM {table} s {join}
            WHERE {dirty} AND typeof(s.payload)<>'blob'""",
        (origin,),
    )
    for identity, link, value in rows:
        normalized = normalize(value)
        if normalized:
            yield origin, identity, *normalized, link


def refresh_codes(conn, normalize):
    if not conn.in_transaction:
        raise RuntimeError("笼卡码索引只能在写事务内刷新")
    changed = [row[0] for row in conn.execute("SELECT DISTINCT origin FROM intake_code_dirty")]
    if not changed:
        return
    # An INSERT OR REPLACE need not run delete triggers. Remove all affected
    # keys first, and keep dirty markers until every projection has succeeded.
    for origin in changed:
        conn.execute(
            """DELETE FROM intake_code_index WHERE origin=? AND record_id IN
            (SELECT record_id FROM intake_code_dirty WHERE origin=?)""",
            (origin, origin),
        )
        conn.executemany(
            """INSERT INTO intake_code_index(origin,record_id,code,sequence,link)
               VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING""",
            _changed_codes(conn, origin, normalize),
        )
    conn.execute("DELETE FROM intake_code_dirty")


class CardReservations:
    """Only use in the allocating write transaction after refreshing changed sources."""

    def __init__(self, conn, exclude_batch_id):
        self.conn = conn
        self.clause = ""
        self.params = ()
        if exclude_batch_id is not None:
            # Only occupancies linked to an own task are excluded. A batch
            # reference on an unrelated/unlinked occupancy is not sufficient.
            self.clause = """ AND CASE WHEN origin='occupancy' THEN link NOT IN (
                SELECT json_extract(payload,'$.id') FROM placement_tasks
                WHERE json_extract(payload,'$.sourceBatchId')=?
                AND json_extract(payload,'$.id') IS NOT NULL AND json_extract(payload,'$.id')!=''
            ) ELSE link IS NOT ? END"""
            self.params = (exclude_batch_id, exclude_batch_id)

    def matching(self, codes):
        if not codes:
            return set()
        with log_stage("intake_codes", "match", component="intake", slow_only=True):
            rows = self.conn.execute(
                "SELECT code FROM intake_code_index WHERE code IN (SELECT value FROM json_each(?))" + self.clause,
                (json.dumps(list(codes)), *self.params),
            )
            return {row[0] for row in rows}

    def highest_sequence(self):
        with log_stage("intake_codes", "highest", component="intake", slow_only=True):
            row = self.conn.execute(
                "SELECT sequence FROM intake_code_index WHERE sequence IS NOT NULL"
                + self.clause
                + " ORDER BY sequence DESC LIMIT 1",
                self.params,
            ).fetchone()
            return row[0] if row else 0

    def short_codes(self):
        with log_stage("intake_codes", "wrap", component="intake", slow_only=True):
            return {
                row[0]
                for row in self.conn.execute(
                    "SELECT code FROM intake_code_index WHERE sequence IS NOT NULL" + self.clause,
                    self.params,
                )
            }
