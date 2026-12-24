"""Streaming dashboard projections; original JSON remains the source of truth."""

import json

from .read_indexes import STATISTICS_FIELDS, STATISTICS_FIELDS_SQL, STATISTICS_INDEX, index_hint


def intake_statistics_rows(conn, start=None, end=None):
    where = "WHERE intake_date >= ? AND intake_date < ?" if start is not None else ""
    order = "intake_date" if start is not None else "COALESCE(intake_date, '')"
    # The indexed expression supplies common rows without reading cards or AI
    # evidence. BLOBs, duplicate keys and non-object roots use the source payload.
    hint = index_hint(conn, STATISTICS_INDEX)
    query = f"""SELECT {STATISTICS_FIELDS_SQL},
        CASE WHEN ({STATISTICS_FIELDS_SQL}) IS NULL THEN payload END
        FROM intake_batches{hint} {where} ORDER BY {order}, rowid"""
    for fields, raw in conn.execute(query, (start, end) if start is not None else ()):
        if fields is not None:
            yield dict(zip(STATISTICS_FIELDS, json.loads(fields), strict=True))
        else:
            yield json.loads(raw)
