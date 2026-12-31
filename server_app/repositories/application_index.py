"""Indexed projections of the original import, including transaction-local changes."""

import json
from contextlib import closing

from server_app.repositories.payload_projection import projected_rows
from server_app.repositories.read_indexes import index_hint

APPLICATION_INDEX = "idx_application_project_v1"
PROJECT_FIELDS = ("iacuc", "project", "pi", "owner", "funding", "fundCode", "projectEndDate")
SEARCH_FIELDS = ("iacuc", "project", "pi", "owner", "funding", "projectStartDate", "projectEndDate")
_PATHS = ",".join(f"'$.{key}'" for key in SEARCH_FIELDS)
_PROJECT_PATHS = ",".join(f"'$.{key}'" for key in PROJECT_FIELDS)

# The structured iacuc column can disagree with an old payload. Only an
# unambiguous plain code is already in normalize_iacuc_number's canonical form.
# Non-ASCII, annotated and duplicate codes must go through the original parser.
PLAIN_CODE = r"""CASE WHEN typeof(payload)='text' AND json_valid(payload) THEN
    CASE WHEN json_type(payload,'$.iacuc')='text'
    AND json_extract(payload,'$.iacuc') NOT GLOB '*[^A-Za-z0-9_-]*'
    AND instr(payload,'\u0000')=0
    AND json_remove(payload,'$.iacuc') IS json_remove(payload,'$.iacuc','$.iacuc')
    THEN json_extract(payload,'$.iacuc') END END COLLATE NOCASE"""

# Multi-path extraction preserves booleans, arrays and large numbers. Missing
# codes differ from explicit null; repeated keys must retain Python's last key.
_SEARCH = f"""CASE WHEN typeof(payload)='text' AND json_valid(payload) THEN
    CASE WHEN json_type(payload,'$.iacuc') IS NOT NULL
    AND json_remove(payload,{_PATHS}) IS json_remove(payload,{_PATHS},{_PATHS})
    THEN json_extract(payload,{_PATHS}) END END"""
# Reception's version is defined by its existing SQLite field extraction,
# including import order and duplicate keys. Never substitute the search view.
_PROJECT = f"""CASE WHEN typeof(payload)='text' AND json_valid(payload)
    THEN json_extract(payload,{_PROJECT_PATHS}) END"""
APPLICATION_DDL = f"""CREATE INDEX IF NOT EXISTS {APPLICATION_INDEX}
    ON experiment_applications({PLAIN_CODE},imported_at,{_SEARCH},{_PROJECT})"""


def _indexed(conn):
    return any(row[1] == APPLICATION_INDEX for row in conn.execute("PRAGMA index_list(experiment_applications)"))


def exact_first(conn, query):
    """Fast limit=1: the first exact code leads every prefix/substring match.

    Count all substrings and take the global import stamp in the same snapshot.
    Any spelling that needs Python's Unicode, whitespace or legacy parsing
    falls back to the complete ordered projection, as does a prefix-only hit.
    """
    if not query or not query.isascii() or not _indexed(conn):
        return None
    table = f"experiment_applications INDEXED BY {APPLICATION_INDEX}"
    row = conn.execute(
        f"""WITH summary AS (
            SELECT max(imported_at) stamp, count(*) total, count({PLAIN_CODE}) plain,
                   count(*) FILTER (WHERE instr(upper({PLAIN_CODE}),?)>0) matches FROM {table}
        ), first_match AS (
            SELECT {_SEARCH} fields FROM {table} WHERE {PLAIN_CODE}=? ORDER BY rowid LIMIT 1
        )
        SELECT stamp,matches,fields FROM summary LEFT JOIN first_match ON true WHERE total>0 AND total=plain""",
        (query, query),
    ).fetchone()
    return row if row is not None and (not row[1] or row[2] is not None) else None


def ranked_matches(conn, query, limit):
    """Bound the returned data while preserving the original Python ranking.

    A plain code is ASCII, so SQLite's upper and binary order agree with
    Python. Keep the import order on ties and for an empty search. Any
    exceptional code or ambiguous returned field takes the legacy path.
    """
    if not query.isascii() or not _indexed(conn):
        return None
    table = f"experiment_applications INDEXED BY {APPLICATION_INDEX}"
    position = f"instr(upper({PLAIN_CODE}),:q)" if query else "1"
    order = f"{position}<>1, upper({PLAIN_CODE}) COLLATE BINARY, rowid" if query else "rowid"
    rows = conn.execute(
        f"""WITH summary AS (
            SELECT max(imported_at) stamp, count(*) total, count({PLAIN_CODE}) plain,
                   count(*) FILTER (WHERE {position}>0) matches FROM {table}
        ), page AS (
            SELECT rowid AS rid, {_SEARCH} fields, {position}<>1 AS partial,
                   upper({PLAIN_CODE}) AS code FROM {table}
            WHERE {position}>0 ORDER BY {order} LIMIT :n
        )
        SELECT stamp, matches, fields FROM summary LEFT JOIN page ON true
            WHERE total>0 AND total=plain ORDER BY {"partial,code COLLATE BINARY," if query else ""}rid""",
        {"q": query, "n": limit},
    ).fetchall()
    if not rows or any(count and fields is None for _, count, fields in rows):
        return None
    return rows


def search_rows(conn, *, expiry=False):
    # Minimal or unmigrated databases still support the single ordered scan.
    if not _indexed(conn):
        return conn.execute("SELECT NULL, imported_at, payload FROM experiment_applications ORDER BY rowid")
    fields = f"json_extract({_SEARCH},'$[0]','$[{SEARCH_FIELDS.index('projectEndDate')}]')" if expiry else _SEARCH
    return conn.execute(
        f"""SELECT {fields},imported_at, CASE WHEN {_SEARCH} IS NULL THEN payload END
            FROM experiment_applications INDEXED BY {APPLICATION_INDEX} ORDER BY rowid"""
    )


def _candidate_query(hint, *, principals=False):
    # Preserve import order for duplicate keys. Annotated and exceptional codes
    # are resolved by each caller's original Python normalization.
    fields = f"json_extract({_SEARCH},'$[0]','$[{SEARCH_FIELDS.index('pi')}]')" if principals else _SEARCH
    query = f"""SELECT rowid AS rid, {fields} AS fields, CASE WHEN {_SEARCH} IS NULL THEN payload END AS raw
        FROM experiment_applications{hint} WHERE {PLAIN_CODE}"""
    return f"{query} IS NULL UNION ALL {query} IN (SELECT value FROM json_each(?)) ORDER BY 1"


def principal_rows(conn, wanted):
    """Keep the global import stamp and all matching projects in one statement.

    No matching code in a nonempty import is distinct from an empty import,
    which still falls back to the historical file.
    """
    hint = index_hint(conn, APPLICATION_INDEX)
    if not hint:
        return None
    sql = f"""WITH summary AS (
        SELECT max(imported_at) AS stamp,count(*) AS total FROM experiment_applications{hint}
    ), candidates AS ({_candidate_query(hint, principals=True)})
    SELECT stamp,rid,fields,raw FROM summary LEFT JOIN candidates ON true WHERE total>0 ORDER BY rid"""
    return conn.execute(sql, (json.dumps(sorted(wanted)),)).fetchall()


def candidate_codes(conn, wanted):
    """Select in original order, including old annotated or ambiguous codes."""
    hint = index_hint(conn, APPLICATION_INDEX)
    if not hint:
        for rowid, item in projected_rows(conn, "experiment_applications", ("iacuc",)):
            yield rowid, item.get("iacuc", "")
        return

    # Read the small projection even for annotated codes. Raw JSON is required
    # only when SQLite cannot preserve the original Python interpretation.
    with closing(conn.execute(_candidate_query(hint), (json.dumps(sorted(wanted)),))) as cursor:
        for rowid, fields, raw in cursor:
            yield rowid, json.loads(fields)[0] if fields is not None else json.loads(raw).get("iacuc", "")


def reception_rows(conn):
    hint = index_hint(conn, APPLICATION_INDEX)
    fields = f"COALESCE({_PROJECT}, json_extract(payload,{_PROJECT_PATHS}))"
    ordered = f"SELECT {fields} fields, imported_at FROM experiment_applications{hint} ORDER BY rowid"
    # SQLite emits compact JSON arrays. Read their exact ordered representation
    # in one crossing, keeping the canonical version sensitive to every project.
    # Bound the temporary aggregate to about 20 MiB. A NUL cannot occur
    # literally in JSON. Over-budget inputs use the original unbounded reader.
    if hint:
        packed, stamp, count = conn.execute(
            f"""SELECT group_concat(CASE WHEN length(CAST(fields AS BLOB))<=1024 THEN fields END, char(0)),
                       max(imported_at),count(*) FROM ({ordered} LIMIT 20001)"""
        ).fetchone()
        if not count:
            return (), None
        if count <= 20000 and packed is not None:
            rows = tuple(packed.split("\0"))
            if len(rows) == count:
                return rows, stamp
    rows = conn.execute(ordered).fetchall()
    return tuple(row["fields"] for row in rows), max((row["imported_at"] for row in rows), default=None)
