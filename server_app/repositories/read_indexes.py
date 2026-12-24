"""Shared expressions for rebuildable SQLite indexes and their exact query counterparts."""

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
