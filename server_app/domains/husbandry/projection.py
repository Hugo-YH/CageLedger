"""Bounded, content-addressed reuse of read-only arrival calculations across report pages."""

import hashlib
import json

from server_app.cache import cache_build_lock, cache_generation, cache_get, cache_set

_ENCODER = json.JSONEncoder(ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value):
    return hashlib.sha256(_ENCODER.encode(value).encode()).hexdigest()


class ReportVersion:
    """The existing canonical [header..., sources, sheetVersions] document.

    For a paged read the source arrays are already encoded in bounded blocks.
    Hash their contents in order, excluding just the outer brackets. Exports
    and direct reads still use the original whole-document calculation.
    """

    def __init__(self, period, end, filters, rooms):
        self.header = ["husbandry-report-v3", period, end, filters, rooms]
        self._stream = None

    def add(self, block):
        if block == b"[]":
            return
        if self._stream is None:
            self._stream = hashlib.sha256(_ENCODER.encode(self.header)[:-1].encode())
            self._stream.update(b",[")
        else:
            self._stream.update(b",")
        self._stream.update(memoryview(block)[1:-1])

    def finish(self, sources, versions):
        if self._stream is None:
            return digest([*self.header, sources, versions])
        result = self._stream.copy()
        result.update(b"],")
        result.update(_ENCODER.encode(versions).encode())
        result.update(b"]")
        return result.hexdigest()


def report_blocks(cursor, context, project, report_version):
    # The caller has already read the authoritative rooms, tasks, movements,
    # activation and cutoff inside its query-only snapshot. Each block also
    # depends on every selected batch and registration field, in row order.
    generation = cache_generation()
    try:
        context_version = digest(context)
    except TypeError:
        # A legacy task may contain a BLOB outside the selected receipts.
        # The original calculation can still handle the relevant entries.
        yield from project(cursor)
        return
    while block := cursor.fetchmany(512):
        try:
            version = digest([tuple(row) for row in block])
        except TypeError:
            # Legacy SQLite BLOBs can still be handled by the original parser.
            rows = list(project(block))
            report_version.add(_ENCODER.encode(rows).encode())
            yield from rows
            continue
        key = f"husbandry_arrivals::{context_version}:{version}"
        rows = None
        content = cache_get(key)
        if content is None:
            with cache_build_lock(key, None):
                content = cache_get(key)
                if content is None:
                    rows = list(project(block))
                    # Store immutable bytes under the shared size and TTL limits.
                    content = _ENCODER.encode(rows).encode()
                    cache_set(key, content, expected_generation=generation)
        report_version.add(content)
        yield from rows if rows is not None else json.loads(content)
