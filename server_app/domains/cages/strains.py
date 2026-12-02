"""Species-scoped strain lookup for editable cage records."""

from server_app.domains.intake.animal_species import canonical_species
from server_app.domains.intake.strain_standard import (
    mouse_strain_options,
    normalize_strain_key,
    standardize_mouse_strain_exact,
)

MAX_QUERY_LENGTH = 160
MAX_OPTIONS = 12

# Keep supplier stock codes distinct. Color alone does not identify a stock.
_REGISTERED_STRAINS = {
    "guinea_pig": {
        "Hartley": ("Hartley 豚鼠", "Hartley guinea pig", "哈特莱", "哈特莱豚鼠", "哈特利", "哈特利豚鼠"),
        "Dunkin-Hartley": ("Dunkin-Hartley 豚鼠", "Dunkin-Hartley guinea pig", "邓金-哈特莱", "邓金-哈特莱豚鼠"),
        "Crl:HA": (),
        "Slac:Hartley": (),
    },
    "rabbit": {
        "新西兰兔": (),
        "新西兰白兔": ("NZW", "New Zealand White", "New Zealand White Rabbit", "新西兰白化兔"),
        "日本大耳白兔": ("日本大耳白",),
        "Crl:KBL(NZW)": (),
        "Nifdc:新西兰白兔": (),
    },
}
_REGISTERED_ALIASES = {
    species: {normalize_strain_key(label): name for name, aliases in entries.items() for label in (name, *aliases)}
    for species, entries in _REGISTERED_STRAINS.items()
}


def standardize_cage_strain(value: str, species: str) -> str:
    if len(value) > MAX_QUERY_LENGTH or not value.strip():
        return ""
    kind = canonical_species(species)
    if kind == "mouse":
        return standardize_mouse_strain_exact(value)
    return _REGISTERED_ALIASES.get(kind, {}).get(normalize_strain_key(value), "")


def cage_strain_lookup(query: str, species: str) -> dict:
    item = standardize_cage_strain(query, species)
    kind = canonical_species(species)
    if kind == "mouse":
        items = mouse_strain_options(query, MAX_OPTIONS)
    else:
        key = normalize_strain_key(query)
        aliases = _REGISTERED_ALIASES.get(kind, {})
        items = list(dict.fromkeys(name for alias, name in aliases.items() if not query or (key and key in alias)))
    return {"item": item, "items": items}
