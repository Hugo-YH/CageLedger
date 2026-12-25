"""Bounded, content-addressed reuse of read-only arrival calculations across report pages."""

import hashlib
import json
from bisect import bisect_right
from itertools import batched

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
        self.period = period
        self.end = end
        self.filters = filters
        self.rooms = rooms
        self.header = ["husbandry-report-v3", period, end, filters, rooms]
        self._stream = None
        self.cacheable = False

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


class _SourceBlocks:
    """Read-only snapshot with request-local decoding of the selected ranges."""

    def __init__(self):
        self._ends = []
        self._blocks = []

    def append(self, count, block):
        if count:
            self._ends.append((self._ends[-1] if self._ends else 0) + count)
            self._blocks.append(block)

    def _load(self, index):
        block = self._blocks[index]
        if isinstance(block, bytes):
            # Only the bytes are shared. Repeated positions on this page use
            # the same local objects without touching another request's data.
            self._blocks[index] = block = json.loads(block)
        return block

    def __iter__(self):
        for index in range(len(self._blocks)):
            yield from self._load(index)

    def __getitem__(self, position):
        if position < 0:
            raise IndexError(position)
        index = bisect_right(self._ends, position)
        start = self._ends[index - 1] if index else 0
        return self._load(index)[position - start]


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
        return project(cursor)
    # Consume the cursor now. A page hit needs the canonical bytes for its
    # version, but can skip rehydrating thousands of source dictionaries.
    blocks = _SourceBlocks()
    report_version.cacheable = True
    while block := cursor.fetchmany(512):
        try:
            version = digest([tuple(row) for row in block])
        except TypeError:
            # Legacy SQLite BLOBs can still be handled by the original parser.
            report_version.cacheable = False
            rows = list(project(block))
            report_version.add(_ENCODER.encode(rows).encode())
            blocks.append(len(rows), rows)
            continue
        key = f"husbandry_arrivals::{context_version}:{version}"
        rows = None
        content = cache_get(key)
        if content is None:
            with cache_build_lock(key, None):
                content = cache_get(key)
                if content is None:
                    rows = list(project(block))
                    # One cache entry per SQL block, with smaller independently
                    # decodable runs. A split batch may contain several sources.
                    content = tuple(
                        (len(run), _ENCODER.encode(run).encode()) for run in batched(rows, 32, strict=False)
                    )
                    cache_set(key, content, expected_generation=generation)
        for count, encoded in content:
            report_version.add(encoded)
            if rows is None:
                blocks.append(count, encoded)
        if rows is not None:
            blocks.append(len(rows), rows)
    return blocks
