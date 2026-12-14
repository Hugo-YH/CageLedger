"""Scan metadata and the two projections of the current registered statement."""

import json


def scan_stage(conn, workflow_id):
    return conn.execute(
        """SELECT w.workflow_status, w.current_version_id, w.source_type,
                  v.version_status, v.workflow_status AS version_workflow_status
           FROM billing_workflows AS w
           LEFT JOIN billing_statement_versions AS v
             ON v.id = w.current_version_id AND v.workflow_id = w.id
           WHERE w.id = ?""",
        (workflow_id,),
    ).fetchone()


def owned_scan(conn, workflow_id, attachment_id):
    return conn.execute(
        "SELECT * FROM billing_workflow_attachments WHERE workflow_id = ? AND id = ?",
        (workflow_id, attachment_id),
    ).fetchone()


def remove_scan(conn, workflow_id, attachment_id, stored_name):
    result = conn.execute(
        "DELETE FROM billing_workflow_attachments WHERE workflow_id = ? AND id = ?",
        (workflow_id, attachment_id),
    )
    if result.rowcount != 1:
        raise LookupError("结算流程附件不存在")
    # A legacy duplicate metadata row may still refer to these bytes.
    return not conn.execute(
        "SELECT 1 FROM billing_workflow_attachments WHERE workflow_id = ? AND stored_name = ?",
        (workflow_id, stored_name),
    ).fetchone()


def replace_registered_scans(conn, workflow_id, version_id, attachments):
    """Change only the attachment arrays. Leave amounts, timestamps and older versions untouched."""
    encoded = json.dumps(attachments, ensure_ascii=False)
    version = conn.execute(
        """UPDATE billing_statement_versions
           SET payload = json_set(payload, '$.statement.attachments', json(?))
           WHERE id = ? AND workflow_id = ? AND version_status = 'active'""",
        (encoded, version_id, workflow_id),
    )
    workflow = conn.execute(
        """UPDATE billing_workflows
           SET payload = CASE WHEN json_type(payload, '$.currentVersion.statement') = 'object'
               THEN json_set(payload, '$.attachments', json(?), '$.currentVersion.statement.attachments', json(?))
               ELSE json_set(payload, '$.attachments', json(?)) END
           WHERE id = ? AND current_version_id = ?""",
        (encoded, encoded, encoded, workflow_id, version_id),
    )
    if version.rowcount != 1 or workflow.rowcount != 1:
        raise LookupError("当前有效结算单不存在")
