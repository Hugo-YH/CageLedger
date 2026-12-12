"""Definitions shared by the business catalogue and its read-only query engine."""

from dataclasses import dataclass, field

DEFAULT_ROWS = 20


@dataclass(frozen=True)
class Field:
    label: str
    kind: str = "text"


@dataclass(frozen=True)
class Relation:
    dataset: str
    local: tuple[str, ...]
    remote: tuple[str, ...]
    many: bool = False


@dataclass(frozen=True)
class Dataset:
    label: str
    grain: str
    source: str
    fields: dict[str, Field]
    key: tuple[str, ...] = ("id",)
    relations: dict[str, Relation] = field(default_factory=dict)
    target: tuple[str, dict[str, str]] | None = None
    description: str = ""


@dataclass(frozen=True)
class ReadAccess:
    account_id: str
    room_ids: frozenset[str] | None
    billing_allowed: bool

    @property
    def restricted(self):
        return self.room_ids is not None


class QueryError(ValueError):
    """A query the caller can correct."""


class QueryLimitError(QueryError):
    """A query exceeded its execution or result allowance."""
