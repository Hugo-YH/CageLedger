"""Page feeding and technical fees together before expanding feeding details."""

from .billing_candidate_model import (
    _workflow_scalar_sql,
    billing_candidate_snapshot_where,
    workflow_column_expr,
)

_MANAGERS = """SELECT DISTINCT manager FROM quantity_sheets qs WHERE qs.month=b.month AND qs.pi=b.pi
    AND TRIM(COALESCE(manager,''))!='' ORDER BY manager"""
_MANAGER = f"COALESCE((SELECT GROUP_CONCAT(manager, '、') FROM ({_MANAGERS})),'')"
_MANAGER_ARRAY = f"(SELECT json_group_array(manager) FROM ({_MANAGERS}))"


def feeding_source(fields):
    where, params = billing_candidate_snapshot_where(source_type="quantity_sheet")
    manager = _MANAGER if "manager" in fields else "''"
    manager_array = _MANAGER_ARRAY if "manager" in fields else "'[]'"
    workflow = workflow_column_expr("quantity_sheet") if "workflow" in fields else "''"
    sql = f"""SELECT 'feeding' AS feeType, 'quantity_sheet' AS sourceType, b.month, b.pi,
        b.iacucs_text AS iacuc, b.iacucs_json AS iacuc_json, {manager} AS manager,
        {manager_array} AS manager_json, b.total_amount AS amount, b.error_message AS error,
        {workflow} AS workflow, NULL AS workflow_id, NULL AS workflow_status, 0 AS has_workflow, b.is_stale AS stale
        FROM billing_candidate_snapshots AS b WHERE {where}"""
    return sql.replace("billing_candidate_snapshots.", "b."), params


def page_query(source, condition, order, fields):
    # A workflow scope can have more than one historical match. Use the
    # original LIMIT 1 lookup once; a plain scope JOIN can duplicate candidates.
    match = _workflow_scalar_sql("quantity_sheet", "rowid").replace("billing_candidate_snapshots.", "b.")
    manager = (
        "b.manager" if "manager" in fields else f"CASE WHEN b.feeType='feeding' THEN {_MANAGER} ELSE b.manager END"
    )
    return f"""WITH page AS MATERIALIZED (
        SELECT * FROM ({source}) WHERE {condition}
        ORDER BY {order} LIMIT ? OFFSET ?
    )
    SELECT b.month,b.pi,b.feeType,b.sourceType,b.iacuc_json,{manager} AS manager,b.amount,b.error,b.stale,
        CASE WHEN b.feeType='feeding' THEN f.id ELSE b.workflow_id END AS workflow_id,
        CASE WHEN b.feeType='feeding' THEN f.workflow_status ELSE b.workflow_status END AS workflow_status,
        CASE WHEN b.feeType='feeding' THEN f.matched_row IS NOT NULL ELSE b.has_workflow END AS has_workflow
    FROM page b LEFT JOIN (SELECT rowid AS matched_row,id,workflow_status FROM billing_workflows) f
        ON f.matched_row=CASE WHEN b.feeType='feeding' THEN {match} END
    ORDER BY {order}"""
