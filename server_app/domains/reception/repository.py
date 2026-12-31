from server_app.config import IACUC_INDEX_PATH, LEGACY_IACUC_INDEX_PATH
from server_app.domains.intake.strain_standard import standardize_strain
from server_app.performance import measure_stage
from server_app.repositories.application_index import PROJECT_FIELDS as PROJECT_FIELDS
from server_app.repositories.application_index import reception_rows
from server_app.repositories.iacuc import read_iacuc_index
from server_app.repositories.intake_identifiers import member_filter, members_available
from server_app.repositories.intake_read_indexes import received_source
from server_app.repositories.person_names import person_options
from server_app.runtime_logging import log_stage

from .application_projection import (
    ProjectionPurpose,
    application_json,
    encode_items,
    encode_rows,
    project_options,
    project_predicate,
    project_sort_values,
)
from .dates import sql_valid_date

FIELDS = {
    "batchNo": "b.batch_no",
    "purchaseOrderNo": "b.purchase_order_no",
    "orderNo": "b.order_no",
    "iacuc": "b.iacuc",
    "supplier": "b.supplier",
    "roomName": "b.room_name",
    "strain": "reception_strain(json_extract(b.payload,'$.strainStandard'),json_extract(b.payload,'$.strainRaw'))",
    "sex": "json_extract(b.payload,'$.sex')",
    "quantity": "b.quantity",
    "pi": "json_extract(a.application,'$.pi')",
    "owner": "json_extract(a.application,'$.owner')",
    "projectMatched": "CASE WHEN a.matches=1 THEN 'true' ELSE 'false' END",
}
APPLICATIONS_BASE = """
WITH application_rows AS (
 SELECT upper(trim(json_extract(value,'$.iacuc'))) code, value FROM json_each(?)
), applications AS (
 SELECT code, count(*) matches, CASE WHEN count(*)=1 THEN max(value) END application
 FROM application_rows WHERE code IS NOT NULL AND code!='' GROUP BY code
)
"""
_SORT_PROJECTS = """
WITH applications AS MATERIALIZED (
    SELECT CAST(key AS TEXT) code, value sort_value FROM json_each(?)
)
"""
_ACTUAL_DAY = "trim(json_extract(r.value,'$.actualReceiptDate'))"
_VALID_RECEIPT = sql_valid_date(_ACTUAL_DAY)
_VALID_ORIGINAL = sql_valid_date("trim(b.intake_date)")


def _date_source(table, receipts, base=APPLICATIONS_BASE):
    # Extract the date text once per delivery. The group decides whether the
    # planned date is eligible, even if the actual date is earlier. Consumers
    # test membership or count distinct batch ids, and sort by the explicit max.
    return (
        base
        + f""", expanded AS MATERIALIZED (
        SELECT b.id,trim(b.intake_date) original, {_ACTUAL_DAY} actual_day
        FROM {table} LEFT JOIN json_each({receipts}) r WHERE b.status='received'
    ), clean AS MATERIALIZED (
        SELECT id,original,CASE WHEN {sql_valid_date("actual_day")} THEN actual_day END actual
        FROM expanded
    ), reception_dates AS MATERIALIZED (
        SELECT id,coalesce(max(actual),CASE WHEN {sql_valid_date("original")} THEN original END) latest,
               CASE WHEN max(actual) IS NOT NULL THEN json_group_array(actual) FILTER (WHERE actual IS NOT NULL)
               WHEN {sql_valid_date("original")} THEN json_array(original) ELSE '[]' END dates
        FROM clean GROUP BY id
    )"""
    )


BASE = _date_source("intake_batches b", "b.payload,'$.receipts'")
APPLICATION_JOIN = " LEFT JOIN applications a ON a.code=upper(trim(b.iacuc))"
JOIN = " FROM intake_batches b" + APPLICATION_JOIN + " JOIN reception_dates d ON d.id=b.id"


def query_source(conn, *, dates, projects=True, base=APPLICATIONS_BASE):
    if dates:
        table, fields = received_source(conn)
        base = _date_source(table, f"{fields},'$[0]'", base)
    join = " FROM intake_batches b" + (APPLICATION_JOIN if projects else "")
    if dates:
        join += " JOIN reception_dates d ON d.id=b.id"
    return base, join


def project_filters(filters):
    return any(filters.get(key) for key in ("pi", "owner", "projectMatched"))


def context(conn, *, purpose: ProjectionPurpose = "selected"):
    # Keep the same import order/version, without decoding the full application
    # objects on each snapshot read. Legacy file-backed indexes retain their path.
    with log_stage("reception_read", "applications", component="reception", slow_only=purpose != "list"):
        rows = reception_rows(conn)
        if rows:
            content, version, lookup = encode_rows(tuple(row["fields"] for row in rows), purpose=purpose)
            index = {"updatedAt": max(row["imported_at"] for row in rows), "source": "database"}
        else:
            index = read_iacuc_index(conn, IACUC_INDEX_PATH, LEGACY_IACUC_INDEX_PATH)
            content, version = encode_items(index.get("items", []))
            lookup = None
        return {
            "json": content,
            "lookup": lookup,
            "version": version,
            "updatedAt": index.get("updatedAt"),
            "source": index.get("source"),
        }


def clause(filters, *, exclude="", conn=None):
    parts, values = ["b.status='received'"], []
    for key, selected in filters.items():
        if key == exclude or not selected:
            continue
        if key == "receiptDate":
            dates = [value for value in selected if value]
            conditions = []
            if dates:
                conditions.append(
                    "EXISTS (SELECT 1 FROM json_each(d.dates) r "
                    "WHERE r.value IN (" + ",".join("?" for _ in dates) + "))"
                )
            if "" in selected:
                conditions.append("json_array_length(d.dates)=0")
            parts.append("(" + " OR ".join(conditions) + ")")
            values.extend(dates)
            continue
        elif key in ("pi", "owner"):
            parts.append(
                f"EXISTS (SELECT 1 FROM json_each(a.application,'$._{key}People') p "
                f"WHERE p.value IN ({','.join('?' for _ in selected)}))"
            )
        elif key in ("purchaseOrderNo", "orderNo", "batchNo") and conn is not None and members_available(conn):
            member_clause, member_values = member_filter(key, selected, alias="b")
            parts.append(
                f"(CAST(coalesce({FIELDS[key]},'') AS TEXT) IN ({','.join('?' for _ in selected)}) OR {member_clause})"
            )
            values.extend(selected)
            values.extend(member_values)
            continue
        else:
            parts.append(f"CAST(coalesce({FIELDS[key]},'') AS TEXT) IN ({','.join('?' for _ in selected)})")
        values.extend(selected)
    return " AND ".join(parts), values


_PROJECT_COLUMNS = frozenset(("pi", "owner", "projectMatched"))


def strain_label(standard, raw):
    name = str(standard).strip() if standard is not None else ""
    return name or standardize_strain(raw)


def _where(conn, filters, lookup, *, exclude="", sort_key=""):
    # The option column excludes its own filter but still needs the same label as the list.
    if exclude == "strain" or sort_key == "strain" or filters.get("strain"):
        conn.create_function("reception_strain", 2, strain_label, deterministic=True)
    if lookup is None:
        return clause(filters, exclude=exclude, conn=conn)
    ordinary = {key: value for key, value in filters.items() if key not in _PROJECT_COLUMNS}
    where, values = clause(ordinary, exclude=exclude, conn=conn)
    predicate, extra = project_predicate(lookup, filters, exclude)
    if predicate:
        where += " AND " + predicate
        values.extend(extra)
    return where, values


def _with_project(row, lookup):
    item = dict(row)
    item["application"] = application_json(lookup.get(item.pop("code")))
    return item


def page(conn, source, params):
    filters = params["columnFilters"]
    lookup = source.get("lookup")
    where, values = _where(conn, filters, lookup, sort_key=params["sortKey"])
    joined_filter = lookup is None and project_filters(filters)
    together = bool(filters.get("receiptDate") or filters.get("strain")) or project_filters(filters)
    if not together:
        with log_stage("reception_read", "count", component="reception"):
            count = conn.execute("SELECT count(*) FROM intake_batches b WHERE " + where, values).fetchone()[0]
    order = FIELDS.get(params["sortKey"], "b.intake_date")
    if params["sortKey"] == "receiptDate":
        order = "d.latest"
    direction = "ASC" if params["sortDir"] == "asc" else "DESC"
    projection = ",".join(
        f"'{key}',{expr}" for key, expr in FIELDS.items() if key not in _PROJECT_COLUMNS and key != "strain"
    )
    extra = ",".join(
        f"'{key}',json_extract(b.payload,'$.{key}')"
        for key in ("strainRaw", "strainStandard", "specification", "receipts", "species", "intakeDate")
    )
    by_project = joined_filter or params["sortKey"] in _PROJECT_COLUMNS
    base = APPLICATIONS_BASE
    data = source["json"] if lookup is None else "[]"
    if by_project and lookup is not None:
        base = _SORT_PROJECTS
        data = project_sort_values(lookup, params["sortKey"])
        order = "coalesce(a.sort_value,'false')" if params["sortKey"] == "projectMatched" else "a.sort_value"
    # Default order only needs the latest valid delivery per batch. An earlier
    # actual date still takes precedence over a later planned intake date.
    if params["sortKey"] == "receiptDate" and not filters.get("receiptDate"):
        table, fields = received_source(conn)
        if by_project:
            table += APPLICATION_JOIN
        candidates = f"""SELECT b.id,coalesce(
            (SELECT max({_ACTUAL_DAY}) FROM json_each({fields},'$[0]') r WHERE {_VALID_RECEIPT}),
            CASE WHEN {_VALID_ORIGINAL} THEN trim(b.intake_date) END
        ) sort_value FROM {table} WHERE {where}"""
    else:
        base, join = query_source(conn, dates=bool(filters.get("receiptDate")), projects=by_project, base=base)
        candidates = f"SELECT b.id,{order} sort_value" + join + " WHERE " + where
    # Filter and sort globally; only construct summaries for the actual page.
    project = "upper(trim(b.iacuc)) AS code" if lookup is not None else "a.application"
    expand = "" if lookup is not None else APPLICATION_JOIN
    # Date, strain or project filters can make the count as expensive as the page.
    # Read the matching set once and retain its total even past the last page.
    if together:
        base += f", matching AS MATERIALIZED ({candidates})"
        candidates = "SELECT id, sort_value FROM matching"
        total = ", totals.n total"
        selected = "(SELECT count(*) n FROM matching) totals LEFT JOIN selected s ON true LEFT JOIN"
    else:
        total = ""
        selected = "selected s CROSS JOIN"
    sql = (
        base
        + f""", selected AS MATERIALIZED (
        {candidates} ORDER BY sort_value {direction}, 1 ASC LIMIT ? OFFSET ?
    )
    SELECT b.id,b.updated_at,{project},json_object({projection},{extra}) summary{total}
    FROM {selected} intake_batches b ON b.id=s.id {expand}
    ORDER BY s.sort_value {direction},s.id ASC"""
    )
    with log_stage("reception_read", "page", component="reception"):
        rows = conn.execute(sql, [data, *values, params["limit"], params["offset"]]).fetchall()
        if together:
            count = rows[0]["total"]
            rows = [row for row in rows if row["id"] is not None]
        if lookup is not None:
            rows = [_with_project(row, lookup) for row in rows]
    return rows, count


def filter_options(conn, column, filters):
    projects = column in _PROJECT_COLUMNS or project_filters(filters)
    source = context(conn, purpose="options") if projects else {}
    lookup = source.get("lookup")
    where, values = _where(conn, filters, lookup, exclude=column)
    applications = source["json"] if projects and lookup is None else "[]"
    base, join = query_source(
        conn,
        dates=column == "receiptDate" or bool(filters.get("receiptDate")),
        projects=projects and lookup is None,
    )
    if column in _PROJECT_COLUMNS and lookup is not None:
        sql = base + "SELECT upper(trim(b.iacuc)),count(*)" + join + f" WHERE {where} GROUP BY 1"
        return project_options(lookup, column, conn.execute(sql, ["[]", *values]))
    if column == "receiptDate":
        sql = base + "SELECT r.value value,count(DISTINCT b.id) count" + join
        sql += " LEFT JOIN json_each(d.dates) r"
        sql += f" WHERE {where} GROUP BY value ORDER BY value"
    elif column in ("purchaseOrderNo", "orderNo", "batchNo") and members_available(conn):
        sql = base + "SELECT coalesce(im.value,'') value,count(DISTINCT b.id) count" + join
        sql += " LEFT JOIN intake_identifier_members im ON im.batch_id=b.id AND im.kind=?"
        sql += f" WHERE {where} GROUP BY value ORDER BY value"
        values = [column, *values]
    else:
        sql = base + f"SELECT coalesce({FIELDS[column]},'') value,count(*) count" + join
        sql += f" WHERE {where} GROUP BY value ORDER BY value"
    items = [
        {"value": str(row["value"] or ""), "label": str(row["value"] or "未填写"), "count": row["count"]}
        for row in conn.execute(sql, [applications, *values])
    ]
    return person_options({"personFilterMode": "individual"}, column, items)


@measure_stage("reception_read.selected")
def selected(conn, source, ids):
    where = " WHERE b.status='received' AND b.id IN (" + ",".join("?" for _ in ids) + ")"
    lookup = source.get("lookup")
    if lookup is not None:
        sql = "SELECT b.id,b.updated_at,b.payload,upper(trim(b.iacuc)) AS code FROM intake_batches b"
        return [_with_project(row, lookup) for row in conn.execute(sql + where, ids)]
    base, join = query_source(conn, dates=False)
    sql = base + "SELECT b.id,b.updated_at,b.payload,a.application" + join
    return conn.execute(sql + where, [source["json"], *ids]).fetchall()
