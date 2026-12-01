"""Definitions shared by the business catalogue and its read-only query engine."""

from dataclasses import dataclass, field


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


class QueryError(ValueError):
    """A query the caller can correct."""


class QueryLimitError(QueryError):
    """A query exceeded its execution or result allowance."""
