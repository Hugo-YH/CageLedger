"""Normalize animal labels without assigning a default to unknown records."""

import re

from server_app.domains.intake.rules import SPECIES_CODES, species_label
from server_app.shared import clean_text

SPECIES_ALIASES = {
    "mouse": ("小鼠", "mice"),
    "rat": ("大鼠", "rats"),
    "guinea_pig": ("豚鼠", "guinea pig", "guinea pigs"),
    "rabbit": ("兔", "兔子", "家兔", "实验兔", "rabbits"),
    "monkey": ("猴", "猴子", "猕猴", "monkeys", "macaque"),
    "dog": ("犬", "狗", "狗狗", "dogs"),
    "pig": ("猪", "猪仔", "pigs", "swine"),
}
ALIASES = {alias: code for code, aliases in SPECIES_ALIASES.items() for alias in (code, *aliases)}
LEGACY_LABELS = {
    "mouse": re.compile(r"小鼠|\b(?:mouse|mice)\b"),
    "rat": re.compile(r"大鼠|\brats?\b"),
    "guinea_pig": re.compile(r"豚鼠|\bguinea[ _-]pigs?\b"),
    "rabbit": re.compile(r"兔|\brabbits?\b"),
    "monkey": re.compile(r"猴|\b(?:monkeys?|macaques?)\b"),
    "dog": re.compile(r"犬|狗|\b(?:dogs?|canines?)\b"),
    "pig": re.compile(r"猪|(?<!guinea[ _-])\bpigs?\b|\bswine\b"),
}


def requested_species(value):
    return ALIASES.get(clean_text(value).casefold())


def canonical_species(value):
    text = clean_text(value).casefold()
    if code := ALIASES.get(text):
        return code
    matches = [code for code, pattern in LEGACY_LABELS.items() if pattern.search(text)]
    return matches[0] if len(matches) == 1 else None


def animal_label(code):
    return species_label(code) if code in SPECIES_CODES else None
