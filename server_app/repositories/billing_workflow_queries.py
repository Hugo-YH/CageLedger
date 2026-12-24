"""Workflow, version and event retrieval, pagination and filter queries."""

import json

from server_app.cache import cache_build_lock, cache_generation, cache_get, cache_key, cache_set
from server_app.repositories.workflow_sources import append_workflow_source_filter
from server_app.shared import clean_text as clean_filter_text

from .billing_read_indexes import TRACKING_INDEX, TRACKING_WHERE, has_invalid_workflows, workflow_field
from .billing_workflow_projections import (
    billing_workflow_detail_row,
    billing_workflow_event_row,
    billing_workflow_list_row,
    billing_workflow_version_row,
)
from .person_names import column_predicate, individual_mode, person_options, prepare_person_filters
from .read_indexes import index_hint
from .workflow_documents import checked_billing_version_payload


def _locked_progress(payload, statement_path):
    previous = f"json_extract({payload}, '{statement_path}.lockedFromStatus')"
    returned = f"json_type({payload}, '{statement_path}.signedStatementReturned')"
    # Keep this SQL projection equivalent to workflow.rules.unlock_status.
    return f"""CASE
        WHEN {previous} IN ('statement_sent', 'statement_archived') THEN {previous}
        WHEN {returned} = 'false' THEN 'statement_sent'
        ELSE 'statement_archived'
    END"""


def _return_status(field, prefix=""):
    # The legacy bool projection collapses missing values to False. Only JSON
    # booleans and historical integer 0/1 are evidence of a recorded return.
    recorded = f"""CASE
        WHEN {prefix}workflow_status IN ('statement_archived', 'statement_locked')
             AND json_type({prefix}payload, '$.{field}') IN ('true', 'false', 'integer')
        THEN CASE json_extract({prefix}payload, '$.{field}')
            WHEN 1 THEN 'returned' WHEN 0 THEN 'pending' ELSE 'unrecorded'
        END
        ELSE 'unrecorded'
    END"""
    if field == "reimbursementFormReturned":
        return f"""CASE
            WHEN CAST(json_extract({prefix}payload, '$.totalAmount') AS REAL) <= 0 THEN 'not_required'
            ELSE {recorded}
        END"""
    return recorded


def _return_columns(prefix=""):
    return f"""{_return_status("signedStatementReturned", prefix)} AS statement_return_status,
            {_return_status("reimbursementFormReturned", prefix)} AS reimbursement_return_status"""


_WORKFLOW_PROGRESS = f"""CASE WHEN workflow_status = 'statement_locked' THEN COALESCE((
    SELECT {_locked_progress("version.payload", "$.statement")}
    FROM billing_statement_versions AS version
    WHERE version.id = billing_workflows.current_version_id AND version.workflow_id = billing_workflows.id
), {_locked_progress("billing_workflows.payload", "$")}) ELSE workflow_status END"""
_WORKFLOW_ARCHIVE = "CASE WHEN workflow_status = 'statement_locked' THEN 'archived' ELSE 'unarchived' END"
_PROGRESS_LABELS = {
    "in_feeding": "饲养中",
    "statement_generated": "已生成",
    "statement_sent": "已发起",
    "statement_archived": "已登记",
    "statement_signed_returned": "已交回登记（历史）",
    "submitted_to_finance": "已提交财务（历史）",
}
_ARCHIVE_LABELS = {"unarchived": "未归档", "archived": "已归档"}
_RETURN_LABELS = {"unrecorded": "未登记", "pending": "未交回", "returned": "已交回"}
_WORKFLOW_DIMENSIONS = {
    "feeType": (
        "CASE WHEN source_type = 'pi_merged_technical_service' THEN 'technical_service' ELSE 'feeding' END",
        {"feeding": "饲养费", "technical_service": "技术服务费"},
    ),
    "progress": (_WORKFLOW_PROGRESS, _PROGRESS_LABELS),
    "archive": (_WORKFLOW_ARCHIVE, _ARCHIVE_LABELS),
    "signedStatementReturned": (_return_status("signedStatementReturned"), _RETURN_LABELS),
    "reimbursementFormReturned": (
        _return_status("reimbursementFormReturned"),
        {**_RETURN_LABELS, "not_required": "无需报销"},
    ),
}


def _dimension_order(expression, labels):
    cases = " ".join(f"WHEN '{status}' THEN {index}" for index, status in enumerate(labels))
    return f"CASE {expression} {cases} ELSE {len(labels)} END"


def _checked_workflow_payload(row):
    if row is None:
        return None
    workflow = json.loads(row["payload"])
    if not isinstance(workflow, dict):
        raise ValueError("结算流程内容缺失，请核查历史记录")
    version_id = row["current_version_id"] or ""
    embedded = workflow.get("currentVersion") or {}
    if not isinstance(embedded, dict) or any(
        value not in (None, "", expected)
        for value, expected in (
            (workflow.get("id"), row["id"]),
            (workflow.get("currentVersionId"), version_id),
            (embedded.get("id"), version_id),
        )
    ):
        raise ValueError("结算流程的当前版本指针不一致，请核查历史记录")
    return {**workflow, "id": row["id"], "currentVersionId": version_id}


def get_billing_workflow_by_key(conn, business_key):
    return _checked_workflow_payload(
        conn.execute(
            "SELECT id,current_version_id,payload FROM billing_workflows WHERE business_key=?", (business_key,)
        ).fetchone()
    )


def get_billing_workflow(conn, workflow_id):
    return _checked_workflow_payload(
        conn.execute(
            "SELECT id,current_version_id,payload FROM billing_workflows WHERE id=?", (workflow_id,)
        ).fetchone()
    )


def get_billing_workflow_detail(conn, workflow_id):
    _cache_generation = cache_generation()
    key = cache_key("billing_workflows::detail", workflow_id=workflow_id)
    cached = cache_get(key, connection=conn)
    if cached is not None:
        return cached
    row = conn.execute(
        f"""
        SELECT
            workflows.id,
            workflows.business_key,
            workflows.iacuc,
            workflows.month,
            workflows.source_type,
            workflows.workflow_status,
            workflows.current_version_id,
            workflows.current_version_no,
            workflows.latest_event_at,
            json_extract(workflows.payload, '$.scopeType') AS scope_type,
            json_extract(workflows.payload, '$.scopeKey') AS scope_key,
            json_extract(workflows.payload, '$.iacucs') AS iacucs_json,
            json_extract(workflows.payload, '$.pi') AS pi,
            json_extract(workflows.payload, '$.project') AS project,
            json_extract(workflows.payload, '$.owner') AS owner,
            json_extract(workflows.payload, '$.funding') AS funding,
            json_extract(workflows.payload, '$.manager') AS manager,
            json_extract(workflows.payload, '$.totalAmount') AS total_amount,
            json_extract(workflows.payload, '$.totalCageDays') AS total_cage_days,
            json_extract(workflows.payload, '$.generatedAt') AS generated_at,
            json_extract(workflows.payload, '$.sentAt') AS sent_at,
            json_extract(workflows.payload, '$.sentBy') AS sent_by,
            json_extract(workflows.payload, '$.sheetUpdatedAt') AS sheet_updated_at,
            json_extract(workflows.payload, '$.signedReturnedAt') AS signed_returned_at,
            json_extract(workflows.payload, '$.submittedToFinanceAt') AS submitted_to_finance_at,
            json_extract(workflows.payload, '$.registeredAt') AS registered_at,
            json_extract(workflows.payload, '$.archivedAt') AS archived_at,
            json_extract(workflows.payload, '$.lockedFromStatus') AS locked_from_status,
            json_extract(workflows.payload, '$.receivedAmount') AS received_amount,
            json_extract(workflows.payload, '$.reimbursementFormNos') AS reimbursement_form_nos_json,
            json_extract(workflows.payload, '$.reimbursementForms') AS reimbursement_forms_json,
            {_return_columns("workflows.")},
            json_extract(workflows.payload, '$.signedStatementReturned') AS signed_statement_returned,
            json_extract(workflows.payload, '$.signedStatementNote') AS signed_statement_note,
            json_extract(workflows.payload, '$.reimbursementFormReturned') AS reimbursement_form_returned,
            json_extract(workflows.payload, '$.reimbursementFormNote') AS reimbursement_form_note,
            json_extract(workflows.payload, '$.registeredBy') AS registered_by_json,
            json_extract(workflows.payload, '$.attachments') AS attachments_json,
            versions.id AS cv_id,
            versions.workflow_id AS cv_workflow_id,
            versions.version_no AS cv_version_no,
            versions.version_status AS cv_version_status,
            versions.workflow_status AS cv_workflow_status,
            versions.generated_at AS cv_generated_at,
            versions.voided_at AS cv_voided_at,
            json_extract(versions.payload, '$.voidedBy') AS cv_voided_by,
            json_extract(versions.payload, '$.voidReason') AS cv_void_reason,
            json_extract(versions.payload, '$.documentNumber') AS cv_document_number,
            json_extract(versions.payload, '$.summary') AS cv_summary_json
        FROM billing_workflows AS workflows
        LEFT JOIN billing_statement_versions AS versions
          ON versions.id = workflows.current_version_id
         AND versions.workflow_id = workflows.id
        WHERE workflows.id = ?
        """,
        (workflow_id,),
    ).fetchone()
    return cache_set(
        key,
        billing_workflow_detail_row(row) if row else None,
        expected_generation=_cache_generation if conn.in_transaction is not True else -1,
    )


def get_billing_version(conn, version_id, *, workflow_id=None, active_only=False):
    row = conn.execute(
        """SELECT id AS version_id,workflow_id,payload FROM billing_statement_versions
           WHERE id=? AND (? IS NULL OR workflow_id=?) AND (NOT ? OR version_status='active')""",
        (version_id, workflow_id, workflow_id, active_only),
    ).fetchone()
    return checked_billing_version_payload(row, fill_identity=True) if row else None


def list_billing_workflows(conn):
    rows = conn.execute("SELECT payload FROM billing_workflows ORDER BY month DESC, rowid DESC").fetchall()
    return [json.loads(row["payload"]) for row in rows]


def list_billing_workflows_by_month(conn, month):
    rows = conn.execute(
        """
        SELECT payload
        FROM billing_workflows
        WHERE month = ?
          AND json_extract(payload, '$.pi') IS NOT NULL
          AND (json_extract(payload, '$.revertedAt') IS NULL OR json_extract(payload, '$.revertedAt') = '')
        ORDER BY rowid DESC
        """,
        (month,),
    ).fetchall()
    return [json.loads(row["payload"]) for row in rows]


def list_billing_workflows_page(conn, filters, clean_text, workflow_status_finance):
    _cache_generation = cache_generation()
    filters = prepare_person_filters(conn, filters, "billing_workflows", {"pi": "json_extract(payload, '$.pi')"})
    where, params = _billing_workflow_list_filter_where(filters, clean_text, workflow_status_finance)
    order_by = _billing_workflow_order_by(filters)
    key = cache_key(
        "billing_workflows",
        limit=filters["limit"],
        offset=filters["offset"],
        where=where,
        params=params,
        order_by=order_by,
    )
    cached = cache_get(key, connection=conn)
    if cached is not None:
        return cached
    with cache_build_lock(key, conn):
        cached = cache_get(key, connection=conn)
        if cached is not None:
            return cached
        payload = _workflow_page(conn, filters, where, params, order_by)
        return cache_set(key, payload, expected_generation=_cache_generation if not conn.in_transaction else -1)


def _workflow_page(conn, filters, where, params, order_by):
    where_clause = f" WHERE {where}" if where else ""
    hint = index_hint(conn, TRACKING_INDEX) if where == TRACKING_WHERE else ""
    total = conn.execute(f"SELECT COUNT(*) FROM billing_workflows{hint}{where_clause}", tuple(params)).fetchone()[0]
    if filters.get("sortKey") == "totalAmount" and not has_invalid_workflows(conn):
        order_by = order_by.replace("json_extract(payload, '$.totalAmount')", workflow_field("totalAmount"))
    # Select the page before reading notes, attachment metadata and return
    # fields. In particular, a non-indexed sort must not expand the entire list.
    if order_by != "month DESC, rowid DESC":
        hint = ""
    rows = conn.execute(
        f"""
        WITH page AS MATERIALIZED (
            SELECT rowid AS page_rowid FROM billing_workflows{hint}{where_clause}
            ORDER BY {order_by} LIMIT ? OFFSET ?
        )
        SELECT
            id,
            business_key,
            iacuc,
            month,
            source_type,
            workflow_status,
            current_version_id,
            current_version_no,
            latest_event_at,
            json_extract(payload, '$.scopeType') AS scope_type,
            json_extract(payload, '$.scopeKey') AS scope_key,
            json_extract(payload, '$.iacucs') AS iacucs_json,
            json_extract(payload, '$.pi') AS pi,
            json_extract(payload, '$.project') AS project,
            json_extract(payload, '$.owner') AS owner,
            json_extract(payload, '$.funding') AS funding,
            json_extract(payload, '$.manager') AS manager,
            json_extract(payload, '$.totalAmount') AS total_amount,
            json_extract(payload, '$.totalCageDays') AS total_cage_days,
            json_extract(payload, '$.generatedAt') AS generated_at,
            json_extract(payload, '$.sentAt') AS sent_at,
            json_extract(payload, '$.sentBy') AS sent_by,
            json_extract(payload, '$.sheetUpdatedAt') AS sheet_updated_at,
            json_extract(payload, '$.signedReturnedAt') AS signed_returned_at,
            json_extract(payload, '$.submittedToFinanceAt') AS submitted_to_finance_at,
            json_extract(payload, '$.registeredAt') AS registered_at,
            json_extract(payload, '$.archivedAt') AS archived_at,
            json_extract(payload, '$.lockedFromStatus') AS locked_from_status,
            json_extract(payload, '$.receivedAmount') AS received_amount,
            json_extract(payload, '$.reimbursementFormNos') AS reimbursement_form_nos_json,
            json_extract(payload, '$.reimbursementForms') AS reimbursement_forms_json,
            {_return_columns()},
            json_extract(payload, '$.signedStatementReturned') AS signed_statement_returned,
            json_extract(payload, '$.signedStatementNote') AS signed_statement_note,
            json_extract(payload, '$.reimbursementFormReturned') AS reimbursement_form_returned,
            json_extract(payload, '$.reimbursementFormNote') AS reimbursement_form_note,
            json_extract(payload, '$.registeredBy') AS registered_by_json,
            json_extract(payload, '$.attachments') AS attachments_json
        FROM page CROSS JOIN billing_workflows ON billing_workflows.rowid=page.page_rowid
        ORDER BY {order_by}
        """,
        (*params, filters["limit"], filters["offset"]),
    ).fetchall()
    return {
        "items": [billing_workflow_list_row(row) for row in rows],
        "page": {
            "limit": filters["limit"],
            "offset": filters["offset"],
            "total": total,
            "hasMore": filters["offset"] + filters["limit"] < total,
        },
    }


def _billing_workflow_order_by(filters):
    sort_key = str(filters.get("sortKey", "") or "").strip()
    sort_dir = "ASC" if str(filters.get("sortDir", "") or "").lower() == "asc" else "DESC"
    expressions = {
        "month": "month",
        "pi": "json_extract(payload, '$.pi') COLLATE NOCASE",
        "manager": "json_extract(payload, '$.manager') COLLATE NOCASE",
        "iacuc": "iacuc COLLATE NOCASE",
        "totalAmount": "json_extract(payload, '$.totalAmount')",
        "latestEventAt": "latest_event_at",
        "workflowStatus": "workflow_status COLLATE NOCASE",
    }
    expression = (
        _dimension_order(*_WORKFLOW_DIMENSIONS[sort_key])
        if sort_key in _WORKFLOW_DIMENSIONS
        else expressions.get(sort_key)
    )
    if expression:
        return f"{expression} {sort_dir}, month DESC, rowid DESC"
    return "month DESC, rowid DESC"


def list_billing_workflow_filter_options(conn, filters, column):
    filters = prepare_person_filters(
        conn, filters, "billing_workflows", {"pi": "json_extract(payload, '$.pi')"}, exclude=column
    )
    if column in _WORKFLOW_DIMENSIONS:
        where, params = _billing_workflow_list_filter_where(
            filters, clean_filter_text, "submitted_to_finance", exclude_column=column
        )
        expression, labels = _WORKFLOW_DIMENSIONS[column]
        where_clause = f" WHERE {where}" if where else ""
        rows = conn.execute(
            f"""SELECT {expression} AS value, COUNT(*) AS count
                FROM billing_workflows{where_clause}
                GROUP BY value ORDER BY value COLLATE NOCASE""",
            params,
        ).fetchall()
        return [
            {"value": row["value"], "label": labels.get(row["value"], row["value"]), "count": row["count"]}
            for row in rows
            if row["value"]
        ]
    where, params = _billing_workflow_filter_where(filters, exclude_column=column)
    where_clause = f" WHERE {where}" if where else ""
    if column == "status":
        rows = conn.execute(
            f"""
            SELECT workflow_status AS value,
                   CASE workflow_status
                       WHEN 'statement_generated' THEN '已生成'
                       WHEN 'statement_sent' THEN '已发起'
                       WHEN 'statement_archived' THEN '未归档（已登记）'
                       WHEN 'statement_locked' THEN '已归档'
                       ELSE workflow_status
                   END AS label,
                   COUNT(*) AS count
            FROM billing_workflows
            {where_clause + " AND " if where_clause else "WHERE "}workflow_status <> 'statement_generated'
            GROUP BY value, label
            ORDER BY value COLLATE NOCASE
            """,
            tuple(params),
        ).fetchall()
    elif column == "iacuc":
        rows = conn.execute(
            f"""
            SELECT value, value AS label, COUNT(*) AS count
            FROM billing_workflows, json_each(json_extract(billing_workflows.payload, '$.iacucs'))
            {where_clause}
            GROUP BY value
            ORDER BY value COLLATE NOCASE
            LIMIT 500
            """,
            tuple(params),
        ).fetchall()
    else:
        expressions = {
            "month": "month",
            "pi": "json_extract(payload, '$.pi')",
            "manager": "json_extract(payload, '$.manager')",
        }
        expression = expressions.get(column)
        if not expression:
            return []
        # Corrupt legacy rows keep their old failure behavior. The guarded
        # expression indexes may be used only when all rows are valid.
        if column in ("pi", "manager") and not has_invalid_workflows(conn):
            expression = workflow_field(column)
        limit = "" if column == "month" or individual_mode(filters, column) else "LIMIT 500"
        rows = conn.execute(
            f"""
            SELECT {expression} AS value, {expression} AS label, COUNT(*) AS count
            FROM billing_workflows
            {where_clause + " AND " if where_clause else "WHERE "}{expression} IS NOT NULL AND {expression} != ''
            GROUP BY value
            ORDER BY value COLLATE NOCASE
            {limit}
            """,
            tuple(params),
        ).fetchall()
    items = [
        {"value": row["value"] or "", "label": row["label"] or row["value"] or "", "count": row["count"]}
        for row in rows
        if row["value"]
    ]

    return person_options(filters, column, items)


def _billing_workflow_list_filter_where(filters, clean_text, workflow_status_finance, *, exclude_column=""):
    where, params = _billing_workflow_filter_where(filters, exclude_column=exclude_column)
    clauses = [where] if where else []
    column_filters = filters.get("columnFilters") or {}
    for column, expression in (("month", "month"), ("pi", "json_extract(payload, '$.pi')")):
        value = clean_text(filters.get(column, ""))
        if not column_filters.get(column) and value:
            clauses.append(f"{expression} = ?")
            params.append(value)
    if not column_filters.get("status"):
        status = clean_text(filters.get("status", ""))
        if status in ("todo", "done"):
            clauses.append("workflow_status <> ?" if status == "todo" else "workflow_status = ?")
            params.append(workflow_status_finance)
        elif status and status != "all":
            clauses.append("workflow_status = ?")
            params.append(status)
        else:
            # 核销工作台只展示已发起之后的阶段，已生成在按项目负责人结算处理。
            clauses.append(TRACKING_WHERE)
    append_workflow_source_filter(clauses, params, clean_text(filters.get("sourceType", "")))
    if clean_text(filters.get("iacuc", "")):
        clauses.append("iacuc = ?")
        params.append(filters["iacuc"])
    return " AND ".join(clauses), params


def _billing_workflow_filter_where(filters, exclude_column=""):
    clauses = []
    params = []
    scalar_columns = {
        "month": "month",
        "pi": "json_extract(payload, '$.pi')",
        "manager": "json_extract(payload, '$.manager')",
        "status": "workflow_status",
        **{column: expression for column, (expression, _) in _WORKFLOW_DIMENSIONS.items()},
    }
    for column, expression in scalar_columns.items():
        if column == exclude_column:
            continue
        values = (filters.get("columnFilters") or {}).get(column) or []
        if not values:
            continue
        clause, selected = column_predicate(filters, column, expression, values)
        clauses.append(clause)
        params.extend(selected)
    iacuc_values = [] if exclude_column == "iacuc" else (filters.get("columnFilters") or {}).get("iacuc") or []
    if iacuc_values:
        placeholders = ", ".join("?" for _ in iacuc_values)
        clauses.append(
            f"EXISTS (SELECT 1 FROM json_each(json_extract(payload, '$.iacucs')) WHERE json_each.value IN ({placeholders}))"
        )
        params.extend(iacuc_values)
    return " AND ".join(clauses), params


def list_billing_workflow_versions(conn, workflow_id):
    _cache_generation = cache_generation()
    key = cache_key("billing_workflows::versions", workflow_id=workflow_id)
    cached = cache_get(key, connection=conn)
    if cached is not None:
        return cached
    rows = conn.execute(
        """
        SELECT
            id,
            workflow_id,
            version_no,
            version_status,
            workflow_status,
            generated_at,
            voided_at,
            json_extract(payload, '$.voidedBy') AS voided_by,
            json_extract(payload, '$.voidReason') AS void_reason,
            json_extract(payload, '$.documentNumber') AS document_number,
            json_extract(payload, '$.summary') AS summary_json
        FROM billing_statement_versions
        WHERE workflow_id = ?
        ORDER BY version_no DESC, rowid DESC
        """,
        (workflow_id,),
    ).fetchall()
    return cache_set(
        key,
        [billing_workflow_version_row(row) for row in rows],
        expected_generation=_cache_generation if conn.in_transaction is not True else -1,
    )


def list_billing_workflow_events(conn, workflow_id):
    _cache_generation = cache_generation()
    key = cache_key("billing_workflows::events", workflow_id=workflow_id)
    cached = cache_get(key, connection=conn)
    if cached is not None:
        return cached
    rows = conn.execute(
        """
        SELECT
            id,
            workflow_id,
            version_id,
            event_type,
            from_status,
            to_status,
            at,
            json_extract(payload, '$.actor.id') AS actor_id,
            json_extract(payload, '$.actor.username') AS actor_username,
            json_extract(payload, '$.actor.displayName') AS actor_display_name,
            json_extract(payload, '$.note') AS note,
            json_extract(payload, '$.signedStatementNote') AS signed_statement_note,
            json_extract(payload, '$.reimbursementFormNote') AS reimbursement_form_note
        FROM billing_workflow_events
        WHERE workflow_id = ?
        ORDER BY at DESC, rowid DESC
        """,
        (workflow_id,),
    ).fetchall()
    return cache_set(
        key,
        [billing_workflow_event_row(row) for row in rows],
        expected_generation=_cache_generation if conn.in_transaction is not True else -1,
    )
