"""Construct fixed SQL projections and their associated field definitions."""

from .model import Dataset, Field, Relation

Column = tuple[str, str] | tuple[str, str, str]


def project(
    label, grain, tables, columns: dict[str, Column], *, key=("id",), relations=None, target=None, description=""
):
    select = ", ".join(f'{column[0]} AS "{name}"' for name, column in columns.items())
    return Dataset(
        label=label,
        grain=grain,
        source=f"SELECT {select} FROM {tables}",
        fields={name: Field(*column[1:]) for name, column in columns.items()},
        key=key,
        relations=relations or {},
        target=target,
        description=description,
    )


def link(dataset, local, remote="id", *, many=False):
    return Relation(dataset, (local,), (remote,), many=many)
