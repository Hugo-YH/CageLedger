"""Read persisted workflow documents and their quantity-sheet membership."""

import json

from .billing_read_indexes import LOCK_SOURCES_INDEX, QUANTITY_TYPES, lock_sources_read
from .read_indexes import index_hint


def checked_billing_version_payload(row, *, fill_identity=False):
    """Validate redundant identities against the relational version and workflow."""
    version = json.loads(row["payload"])
    statement = version.get("statement") if isinstance(version, dict) else None
    if not isinstance(statement, dict) or not statement or not version.get("id"):
        raise ValueError("结算版本内容缺失，请核查历史记录")
    version_id, workflow_id = row["version_id"], row["workflow_id"]
    if version["id"] != version_id or any(
        value not in (None, "", expected)
        for value, expected in (
            (version.get("workflowId"), workflow_id),
            (statement.get("workflowId"), workflow_id),
            (statement.get("id"), version_id),
            (statement.get("versionId"), version_id),
        )
    ):
        raise ValueError("结算版本与存档身份不一致，请核查历史记录")
    if fill_identity:
        return {
            **version,
            "workflowId": workflow_id,
            "statement": {**statement, "id": version_id, "versionId": version_id, "workflowId": workflow_id},
        }
    return version


def workflow_line_version(conn, workflow_id, version_id):
    return conn.execute(
        """SELECT w.id AS workflow_id, w.source_type, w.current_version_id, v.id AS version_id,
                  CASE WHEN v.id IS NULL OR v.id=w.current_version_id THEN w.workflow_status
                       ELSE v.workflow_status END AS workflow_status,
                  EXISTS(SELECT 1 FROM billing_statement_version_lines l WHERE l.version_id=v.id) AS has_lines
           FROM billing_workflows w
           LEFT JOIN billing_statement_versions v
             ON v.workflow_id=w.id AND v.id=COALESCE(NULLIF(?, ''), w.current_version_id)
           WHERE w.id=?""",
        (version_id, workflow_id),
    ).fetchone()


def frozen_workflow_versions(conn, keys, source_type, statuses):
    """Select the same latest row as frozen_workflow_version for each PI scope."""
    keys = list(dict.fromkeys(keys))
    result = {}
    for offset in range(0, len(keys), 200):
        batch = keys[offset : offset + 200]
        scopes = ",".join("(?,?)" for _ in batch)
        marks = ",".join("?" for _ in statuses)
        # Drive the indexed lookup once per requested month. Joining by PI
        # first can reparse that month's workflow JSON for every requested PI
        # or scan frozen workflows across all historical months.
        rows = conn.execute(
            f"""WITH requested(month,pi) AS (VALUES {scopes})
                SELECT requested.month,requested.pi,w.id AS workflow_id,v.id AS version_id,v.payload,v.version_status
                FROM (SELECT DISTINCT month FROM requested) months
                CROSS JOIN billing_workflows w ON w.month=months.month
                JOIN requested
                  ON w.month=requested.month AND COALESCE(json_extract(w.payload,'$.pi'),'')=requested.pi
                LEFT JOIN billing_statement_versions v ON v.id=w.current_version_id AND v.workflow_id=w.id
                WHERE w.source_type=? AND w.workflow_status IN ({marks})
                ORDER BY w.latest_event_at DESC,w.id""",
            [*[value for key in batch for value in key], source_type, *statuses],
        )
        for row in rows:
            result.setdefault((row["month"], row["pi"]), row)
    return result


def frozen_workflow_version(conn, month, pi, source_type, statuses, *, source_id="", iacuc=""):
    placeholders = ",".join("?" for _ in statuses)
    scope = "COALESCE(json_extract(w.payload, '$.pi'), '')=?"
    scope_params = [pi]
    iacuc_scope = """(w.iacuc=? OR EXISTS (
        SELECT 1 FROM json_each(w.payload, '$.iacucs') i WHERE i.value=?))"""
    if source_id:
        scope = f"""(
            EXISTS (SELECT 1 FROM json_each(v.payload, '$.statement.sourceIds') s WHERE s.value=?)
            OR json_extract(v.payload, '$.statement.sourceId')=?
            OR (
                COALESCE(json_array_length(v.payload, '$.statement.sourceIds'), 0)=0
                AND COALESCE(json_extract(v.payload, '$.statement.sourceId'), '')=''
                AND {scope} AND {iacuc_scope}
            ))"""
        scope_params = [source_id, source_id, pi, iacuc, iacuc]
    elif iacuc:
        scope = f"{scope} AND {iacuc_scope}" if pi else iacuc_scope
        scope_params = [pi, iacuc, iacuc] if pi else [iacuc, iacuc]
    return conn.execute(
        f"""SELECT w.id AS workflow_id, v.id AS version_id, v.payload, v.version_status
            FROM billing_workflows w
            LEFT JOIN billing_statement_versions v ON v.id=w.current_version_id AND v.workflow_id=w.id
            WHERE w.month=? AND w.source_type=?
              AND {scope}
              AND w.workflow_status IN ({placeholders})
            ORDER BY w.latest_event_at DESC, w.id LIMIT 1""",
        [month, source_type, *scope_params, *statuses],
    ).fetchone()


_LEGACY_QUANTITY_SCOPE = """q.pi=json_extract(w.payload, '$.pi')
    AND (
        COALESCE(json_array_length(w.payload, '$.iacucs'), 0)=0
        OR EXISTS (SELECT 1 FROM json_each(w.payload, '$.iacucs') i WHERE i.value=q.iacuc)
    )"""


def protected_quantity_sheet_ids(conn, statuses, *, sheet_ids=None):
    if sheet_ids is None:
        return _batch_protected_quantity_sheet_ids(conn, statuses, None)
    sheet_ids = list(sheet_ids)
    if not sheet_ids:
        return set()
    if len(sheet_ids) > 1:
        return _batch_protected_quantity_sheet_ids(conn, statuses, sheet_ids)
    placeholders = ",".join("?" for _ in statuses)
    rows = conn.execute(
        f"""SELECT DISTINCT q.id
            FROM quantity_sheets q
            JOIN billing_workflows w ON w.month=q.month
            LEFT JOIN billing_statement_versions v ON v.id=w.current_version_id AND v.workflow_id=w.id
            WHERE w.source_type IN ('quantity_sheet', 'pi_merged_quantity_sheet')
              AND w.workflow_status IN ({placeholders})
              AND q.id IN (SELECT value FROM json_each(?))
              AND (
                EXISTS (SELECT 1 FROM json_each(v.payload, '$.statement.sourceIds') s WHERE s.value=q.id)
                OR json_extract(v.payload, '$.statement.sourceId')=q.id
                OR (
                  COALESCE(json_array_length(v.payload, '$.statement.sourceIds'), 0)=0
                  AND COALESCE(json_extract(v.payload, '$.statement.sourceId'), '')=''
                  AND {_LEGACY_QUANTITY_SCOPE}
                )
              )""",
        (*statuses, json.dumps(sheet_ids)),
    ).fetchall()
    return {row["id"] for row in rows}


def _batch_protected_quantity_sheet_ids(conn, statuses, sheet_ids):
    placeholders = ",".join("?" for _ in statuses)
    hint = index_hint(conn, LOCK_SOURCES_INDEX)
    # A project import considers all sheets. Expand each frozen version only
    # once per month, just as for the paginated list.
    scope = "" if sheet_ids is None else " WHERE id IN (SELECT value FROM json_each(?))"
    params = () if sheet_ids is None else (json.dumps(sheet_ids),)
    # Keep full documents out of the monthly join. Only a legacy workflow
    # without either form of explicit membership needs its PI/IACUC payload.
    rows = conn.execute(
        f"""WITH requested AS MATERIALIZED (
                SELECT id,month,pi,iacuc FROM quantity_sheets{scope}
            ), frozen AS MATERIALIZED (
                SELECT w.id,w.month,{lock_sources_read("v.payload")} AS sources
                FROM (SELECT DISTINCT month FROM requested) months
                CROSS JOIN billing_workflows w ON w.month=months.month
                LEFT JOIN billing_statement_versions v{hint} ON v.id=w.current_version_id AND v.workflow_id=w.id
                WHERE w.{QUANTITY_TYPES}
                  AND w.workflow_status IN ({placeholders})
            ), merged AS MATERIALIZED (
                SELECT f.month,s.value FROM frozen f CROSS JOIN json_each(f.sources,'$[0]') s
            )
            SELECT q.id FROM merged s JOIN requested q ON q.month=s.month AND s.value=q.id
            UNION
            SELECT q.id FROM frozen f JOIN requested q ON q.month=f.month AND json_extract(f.sources,'$[1]')=q.id
            UNION
            SELECT q.id FROM frozen f CROSS JOIN billing_workflows w ON w.id=f.id JOIN requested q ON q.month=f.month
            WHERE COALESCE(json_array_length(f.sources,'$[0]'),0)=0
              AND COALESCE(json_extract(f.sources,'$[1]'),'')='' AND {_LEGACY_QUANTITY_SCOPE}""",
        (*params, *statuses),
    )
    return {row["id"] for row in rows}
