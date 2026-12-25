"""Projection expressions shared by candidate and workflow queries and SQLite DDL."""

from .billing_candidate_groups import QUANTITY_SETTLEMENT_CALCULATION_VERSION

# The marker is a fixed calculation version, never a request parameter.
_VERSION = QUANTITY_SETTLEMENT_CALCULATION_VERSION.replace("'", "''")
OLD_CALCULATION_SQL = f"source_fingerprint NOT LIKE '%{_VERSION}%'"
VERSION_SOURCES_INDEX = "idx_billing_active_sources"
LOCK_SOURCES_INDEX = "idx_billing_lock_sources"
_LOCK_PATHS = "'$.statement.sourceIds','$.statement.sourceId'"
QUANTITY_TYPES = "source_type IN ('quantity_sheet','pi_merged_quantity_sheet')"


def lock_sources(column="payload"):
    # Both the single-sheet ID and the merged IDs matter, even on an inactive
    # version if it is still referenced by the current workflow.
    return f"CASE WHEN json_valid({column}) THEN json_extract({column},{_LOCK_PATHS}) END"


def lock_sources_read(column):
    # Leave an invalid current version visible to SQLite's usual JSON error.
    return f"coalesce({lock_sources(column)},json_extract({column},{_LOCK_PATHS}))"


TRACKING_INDEX = "idx_billing_tracking_month"
TRACKING_WHERE = "workflow_status <> 'statement_generated'"


def version_sources_sql(column="payload"):
    # Nonstandard shapes (including duplicate statement or sourceIds keys)
    # must follow the original Python parser, not silently become an empty set.
    return f"""CASE WHEN typeof({column})='text' AND json_valid({column}) THEN
        CASE WHEN json_type({column})='object'
        AND (json_type({column},'$.statement') IS NULL OR json_type({column},'$.statement')='object')
        AND (json_type({column},'$.statement.sourceIds') IS NULL
             OR json_type({column},'$.statement.sourceIds')='array')
        AND json_remove({column},'$.statement') IS json_remove({column},'$.statement','$.statement')
        AND json_remove({column},'$.statement.sourceIds') IS
            json_remove({column},'$.statement.sourceIds','$.statement.sourceIds')
        THEN coalesce(json_extract({column},'$.statement.sourceIds'),'[]') END END"""


def workflow_field(field):
    return f"CASE WHEN json_valid(payload) THEN json_extract(payload,'$.{field}') END"


def has_invalid_workflows(conn):
    return bool(conn.execute("SELECT 1 FROM billing_workflows WHERE NOT json_valid(payload) LIMIT 1").fetchone())


BILLING_READ_INDEXES = (
    f"CREATE INDEX IF NOT EXISTS {LOCK_SOURCES_INDEX} ON billing_statement_versions(id,workflow_id,{lock_sources()})",
    "CREATE INDEX IF NOT EXISTS idx_billing_lock_month ON billing_workflows(month,workflow_status,current_version_id,id) "
    f"WHERE {QUANTITY_TYPES}",
    "CREATE INDEX IF NOT EXISTS idx_billing_registry_old ON billing_candidate_snapshots(source_type) "
    f"WHERE {OLD_CALCULATION_SQL}",
    "CREATE INDEX IF NOT EXISTS idx_billing_workflow_invalid ON billing_workflows(source_type) WHERE NOT json_valid(payload)",
    f"CREATE INDEX IF NOT EXISTS {VERSION_SOURCES_INDEX} ON billing_statement_versions(id, {version_sources_sql()}) "
    "WHERE version_status='active'",
    "CREATE INDEX IF NOT EXISTS idx_billing_technical_current ON billing_workflows(source_type,workflow_status,current_version_id) "
    "WHERE source_type='pi_merged_technical_service'",
    f"CREATE INDEX IF NOT EXISTS {TRACKING_INDEX} ON billing_workflows(month) WHERE {TRACKING_WHERE}",
    f"CREATE INDEX IF NOT EXISTS idx_billing_tracking_amount ON billing_workflows({workflow_field('totalAmount')}, month) "
    f"WHERE {TRACKING_WHERE}",
    f"CREATE INDEX IF NOT EXISTS idx_billing_tracking_manager ON billing_workflows({workflow_field('manager')})",
    f"CREATE INDEX IF NOT EXISTS idx_billing_tracking_pi ON billing_workflows({workflow_field('pi')})",
)
