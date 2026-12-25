"""Reuse only pure projection work, keyed by all values read in the current snapshot."""

import hashlib
import json
from collections import Counter
from dataclasses import dataclass
from functools import cached_property, lru_cache
from itertools import batched
from types import MappingProxyType
from typing import Literal, NamedTuple

from server_app.repositories.application_index import PROJECT_FIELDS
from server_app.repositories.person_names import split_person_names

MAX_CACHED_CHARACTERS = 2 * 1024 * 1024
MAX_CACHED_ROWS = 20000
ProjectionPurpose = Literal["list", "selected", "options", "version"]
_SQLITE_UPPER = str.maketrans("abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ")


class Project(NamedTuple):
    fields: str
    pi: tuple
    owner: tuple
    pi_text: str | None
    owner_text: str | None


def _values(rows):
    for block in batched(rows, 128, strict=False):
        yield from json.loads("[" + ",".join(block) + "]")


def _plain(value):
    return value is None or (isinstance(value, str) and "\x00" not in value)


def _unique_projects(rows):
    """Mirror upper(trim(...)) and count(*)=1 for plain JSON text.

    SQLite upper changes only ASCII letters and trim removes ordinary
    spaces. Keep ambiguous codes unmatched. Other SQLite scalar conversions
    and exceptional NULs go through the existing SQL projection.
    """
    lookup = {}
    for fields, values in zip(rows, _values(rows), strict=True):
        code, _, pi, owner, *_ = values
        if code is None:
            continue
        if not (_plain(code) and _plain(pi) and _plain(owner)):
            return None
        code = code.strip(" ")
        key = code.upper() if code.isascii() else code.translate(_SQLITE_UPPER)
        if key:
            lookup[key] = (
                None if key in lookup else Project(fields, split_person_names(pi), split_person_names(owner), pi, owner)
            )
    return MappingProxyType({key: item for key, item in lookup.items() if item is not None})


def application_json(project):
    if project is None:
        return None
    item = dict(zip(PROJECT_FIELDS, json.loads(project.fields), strict=True))
    return json.dumps(
        {**item, "_piPeople": project.pi, "_ownerPeople": project.owner},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )


def project_sort_values(lookup, column):
    """Send one unsplit sort value per unique code, in the original text form."""
    if column == "projectMatched":
        values = dict.fromkeys(lookup, "true")
    else:
        values = {code: getattr(project, column + "_text") for code, project in lookup.items()}
    return json.dumps(values, ensure_ascii=False, separators=(",", ":"))


def project_predicate(lookup, filters, exclude):
    """Translate individual person selections to exact, unique project codes."""
    people = [(k, set(filters[k])) for k in ("pi", "owner") if k != exclude and filters.get(k)]
    states = filters.get("projectMatched") if exclude != "projectMatched" else None
    matched = not states or "true" in states
    unmatched = not people and (not states or "false" in states)
    if matched and unmatched:
        return "", []
    # Keep the status predicate visible to SQLite's partial receipt index.
    # A constant AND 0 could be folded before that index is considered.
    codes = []
    if matched or unmatched:
        codes = [code for code, p in lookup.items() if all(not names.isdisjoint(getattr(p, k)) for k, names in people)]
    test = "NOT IN" if unmatched else "IN"
    return f"coalesce(upper(trim(b.iacuc)),'') {test} (SELECT value FROM json_each(?))", [json.dumps(codes)]


def project_options(lookup, column, codes):
    counts = Counter()
    for code, count in codes:
        project = lookup.get(code)
        if column == "projectMatched":
            counts["true" if project is not None else "false"] += count
        elif project is not None:
            for name in getattr(project, column):
                counts[name] += count
    return [{"value": name, "label": name, "count": counts[name]} for name in sorted(counts)]


def _version(items):
    for item in items:
        for key in ("pi", "owner"):
            item[f"_{key}People"] = split_person_names(item.get(key))
    content = json.dumps(items, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return content, hashlib.sha256(content.encode()).hexdigest()


def encode_items(items):
    return _version([{key: item.get(key) for key in PROJECT_FIELDS} for item in items])


def _encode_rows(rows):
    return _version([dict(zip(PROJECT_FIELDS, fields, strict=True)) for fields in _values(rows)])


@dataclass(frozen=True)
class _Projection:
    rows: tuple

    @cached_property
    def lookup(self):
        return _unique_projects(self.rows)

    @cached_property
    def encoded(self):
        # Filters don't consume the canonical export document or its version.
        return _encode_rows(self.rows)


@lru_cache(maxsize=2)
def _cached_rows(rows):
    return _Projection(rows)


def encode_rows(rows, *, purpose: ProjectionPurpose):
    # Always read the database first, even in a write transaction. No TTL, database
    # identity or import timestamp can stand in for its transaction-visible values.
    # Cache only immutable values. Oversized indexes still work without retention.
    if len(rows) <= MAX_CACHED_ROWS and sum(map(len, rows)) <= MAX_CACHED_CHARACTERS:
        source = _cached_rows(rows)
    else:
        source = _Projection(rows)
    # Registration writes only need the canonical version. Avoid building the
    # read-side project lookup while holding the write lock.
    lookup = None if purpose == "version" else source.lookup
    if purpose == "options" and lookup is not None:
        return None, None, lookup
    return *source.encoded, lookup
