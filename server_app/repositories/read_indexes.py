"""Shared expressions for rebuildable SQLite indexes and their exact query counterparts."""

STAFF_INDEX = "idx_quantity_staff_pending"
# Python str.strip/clean_text, shared with the legacy SQL trim filter. An
# ordinary space inside the string is handled separately by _clean_staff.
_STAFF_CODES = (*range(9, 14), *range(28, 33), 133, 160, 5760, *range(8192, 8203), 8232, 8233, 8239, 8287, 12288)
STAFF_WHITESPACE = "".join(map(chr, _STAFF_CODES))
_STAFF_SPACE = "char(" + ",".join(str(code) for code in _STAFF_CODES if code != 32) + ")"


def _clean_staff(field):
    value = f"json_extract(payload,'$.{field}')"
    return f"""json_type(payload,'$.{field}')='text' AND {value}<>''
        AND trim({value})={value} AND instr({value},'  ')=0
        AND {value} NOT GLOB ('*[' || {_STAFF_SPACE} || ']*')"""


# Skip only a proven no-op. Ambiguous keys, BLOBs, non-strings and empty
# fields keep the full Python/audit/room fallback, including global backfills.
_STAFF_KEYS = "'$.manager','$.roomManager'"
STAFF_PENDING = rf"""CASE WHEN typeof(payload)='text' AND json_valid(payload) THEN
    CASE WHEN instr(payload,'\u0000')=0
        AND json_remove(payload,{_STAFF_KEYS}) IS json_remove(payload,{_STAFF_KEYS},{_STAFF_KEYS})
        AND {_clean_staff("manager")} AND {_clean_staff("roomManager")}
    THEN 0 ELSE 1 END ELSE 1 END"""

PENDING_INDEX = "idx_intake_pending_order"
STATISTICS_INDEX = "idx_intake_statistics"
STATISTICS_FIELDS = ("intakeDate", "quantity", "strainStandard", "strainRaw", "species")
_STAT_PATHS = ",".join(f"'$.{key}'" for key in STATISTICS_FIELDS)

# json_remove deletes the first occurrence of each key. If a second pass
# removes anything else, Python must resolve the duplicate (last key wins).
# Multi-path extraction preserves JSON numbers, booleans and nested values.
STATISTICS_FIELDS_SQL = f"""CASE WHEN typeof(payload)='text' AND json_valid(payload) THEN
    CASE WHEN json_type(payload)='object'
    AND json_remove(payload,{_STAT_PATHS}) IS json_remove(payload,{_STAT_PATHS},{_STAT_PATHS})
    THEN json_extract(payload,{_STAT_PATHS}) END END"""


def index_hint(conn, name):
    # Some standalone readers run on an unmigrated or minimal read-only schema.
    # Only pass fixed application-owned names.
    exists = conn.execute("SELECT 1 FROM sqlite_schema WHERE type='index' AND name=?", (name,)).fetchone()
    return f" INDEXED BY {name}" if exists else ""
