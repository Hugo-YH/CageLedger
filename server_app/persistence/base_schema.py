from server_app.domains.husbandry.repository import initialize as initialize_husbandry
from server_app.persistence.audit_storage import ensure_schema as ensure_audit_storage
from server_app.persistence.billing_snapshot_storage import ensure_schema as ensure_bill_snapshot_storage
from server_app.persistence.money_fields import ensure_schema as ensure_money_fields
from server_app.shared.concurrency import begin_write

from .billing_schema import initialize_billing_schema
from .infrastructure_schema import initialize_infrastructure_schema
from .inspection_schema import initialize_inspection_schema
from .reimbursement_schema import initialize_reimbursement_schema
from .system_schema import initialize_system_schema


def initialize_base_schema(
    conn, *, migrate_schema, repair_missing_cage_slots, create_performance_indexes, ensure_default_admin
):
    # SQLite's implicit transaction starts on the first data write. Reserve
    # the writer before inspecting or altering the schema so that DDL and its
    # backfill commit together, even when another process starts concurrently.
    begin_write(conn)
    try:
        stranded = conn.execute("""
            SELECT name FROM sqlite_schema WHERE type='table'
              AND name IN ('experiment_applications_legacy', 'occupancies_legacy')
            ORDER BY name
        """).fetchall()
        if stranded:
            names = ", ".join(row[0] for row in stranded)
            raise RuntimeError(f"检测到未完成的旧表迁移（{names}），请保留数据库并核对备份后恢复")
        initialize_infrastructure_schema(conn)
        initialize_billing_schema(conn)
        initialize_husbandry(conn)
        initialize_reimbursement_schema(conn)
        initialize_system_schema(conn)
        initialize_inspection_schema(conn)
        ensure_bill_snapshot_storage(conn)
        migrate_schema(conn)
        ensure_money_fields(conn)
        ensure_audit_storage(conn)
        repair_missing_cage_slots(conn)
        create_performance_indexes(conn)
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    ensure_default_admin(conn)
