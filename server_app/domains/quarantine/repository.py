import json
import re
from contextlib import contextmanager

from server_app.domains.intake import SPECIES_CODES
from server_app.domains.reception.dates import sql_valid_date
from server_app.repositories.payload import dump_json
from server_app.shared import clean_text


@contextmanager
def read_snapshot(conn):
    """Own only a short read transaction; never finish a caller's transaction."""
    owned = not conn.in_transaction
    if owned:
        conn.execute("BEGIN")
    try:
        yield
    finally:
        if owned:
            conn.rollback()


def raw_tests_by_batch_ids(conn, batch_ids):
    rows = []
    ids = list(dict.fromkeys(batch_ids))
    for offset in range(0, len(ids), 500):
        chunk = ids[offset : offset + 500]
        marks = ",".join("?" for _ in chunk)
        rows.extend(
            conn.execute(
                f"SELECT batch_id,payload FROM quarantine_tests WHERE batch_id IN ({marks}) ORDER BY updated_at DESC,id",
                chunk,
            )
        )
    return rows


def ensure_schema(conn):
    for table, extra in (
        ("batches", ""),
        ("tests", ", batch_id TEXT NOT NULL REFERENCES quarantine_batches(id)"),
        ("attachments", ", test_id TEXT NOT NULL REFERENCES quarantine_tests(id)"),
        (
            "reports",
            ", test_id TEXT NOT NULL REFERENCES quarantine_tests(id), version INTEGER NOT NULL, UNIQUE(test_id, version)",
        ),
    ):
        conn.execute(
            f"CREATE TABLE IF NOT EXISTS quarantine_{table} (id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL {extra})"
        )
    for table, field in (("tests", "batch_id"), ("attachments", "test_id")):
        conn.execute(f"CREATE INDEX IF NOT EXISTS idx_quarantine_{table}_{field} ON quarantine_{table}({field})")
    # Keep older schemas covered unless their version uniqueness is present.
    version_unique = conn.execute("""SELECT 1 FROM pragma_index_list('quarantine_reports') AS indexes
        WHERE indexes."unique" = 1 AND indexes.partial = 0
        AND (SELECT group_concat(name, ',') FROM pragma_index_info(indexes.name)) = 'test_id,version'""").fetchone()
    lookup_unique = conn.execute("""SELECT "unique" FROM pragma_index_list('quarantine_reports')
        WHERE name = 'idx_quarantine_reports_test_id'""").fetchone()
    if version_unique and (not lookup_unique or not lookup_unique[0]):
        conn.execute("DROP INDEX IF EXISTS idx_quarantine_reports_test_id")
    else:
        conn.execute("CREATE INDEX IF NOT EXISTS idx_quarantine_reports_test_id ON quarantine_reports(test_id)")
    conn.execute(
        """CREATE TABLE IF NOT EXISTS quarantine_number_sequences (
               scope TEXT PRIMARY KEY,
               last_value INTEGER NOT NULL
           )"""
    )
    backfill_number_sequences(conn)
    repair_linked_source_species(conn)


def backfill_number_sequences(conn):
    for batch in all_items(conn, "batches"):
        batch_no = clean_text(batch.get("batchNo") or batch.get("name"))
        if match := re.fullmatch(r"B(\d{6})(\d{2})", batch_no):
            advance_sequence(conn, f"batch:{match.group(1)}", int(match.group(2)))
    for report in all_items(conn, "reports"):
        if match := re.fullmatch(r"(B\d{8})([MEP])(\d{6})(\d{2})", clean_text(report.get("number"))):
            advance_sequence(conn, f"report:{match.group(1)}:{match.group(2)}:{match.group(3)}", int(match.group(4)))


def sequence_value(conn, scope):
    row = conn.execute("SELECT last_value FROM quarantine_number_sequences WHERE scope=?", (scope,)).fetchone()
    return int(row[0]) if row else 0


def advance_sequence(conn, scope, value):
    if value <= sequence_value(conn, scope):
        return
    conn.execute(
        """INSERT INTO quarantine_number_sequences(scope, last_value) VALUES (?, ?)
           ON CONFLICT(scope) DO UPDATE SET last_value=MAX(last_value, excluded.last_value)""",
        (scope, value),
    )


def reserve_sequence(conn, scope, value):
    if value <= sequence_value(conn, scope):
        raise ValueError("编号已经分配过且不能重复使用，请刷新后重试")
    advance_sequence(conn, scope, value)


def repair_linked_source_species(conn):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='intake_batches'").fetchone():
        return
    intake_species = {
        row["id"]: clean_text(json.loads(row["payload"]).get("species"))
        for row in conn.execute("SELECT id, payload FROM intake_batches")
    }
    for row in conn.execute("SELECT id, payload FROM quarantine_batches"):
        payload = json.loads(row["payload"])
        changed = False
        for source in payload.get("sources", []):
            species = intake_species.get(clean_text(source.get("intakeId")))
            if species in SPECIES_CODES and source.get("species") != species:
                source["species"] = species
                changed = True
        if changed:
            conn.execute("UPDATE quarantine_batches SET payload=? WHERE id=?", (dump_json(payload), row["id"]))


def get(conn, table, entity_id):
    row = conn.execute(f"SELECT payload FROM quarantine_{table} WHERE id=?", (entity_id,)).fetchone()
    if not row:
        raise LookupError("检疫记录不存在")
    return json.loads(row[0])


def all_items(conn, table, parent=None):
    field = "batch_id" if table == "tests" else "test_id"
    where, args = (f"WHERE {field}=?", (parent,)) if parent else ("", ())
    if table == "attachments":
        where += (" AND " if where else "WHERE ") + "COALESCE(json_extract(payload, '$.removed'), 0) = 0"
    return [
        json.loads(row[0])
        for row in conn.execute(f"SELECT payload FROM quarantine_{table} {where} ORDER BY updated_at DESC, id", args)
    ]


def tests_by_batch_ids(conn, batch_ids):
    grouped = {}
    ids = list(dict.fromkeys(batch_ids))
    for offset in range(0, len(ids), 500):
        chunk = ids[offset : offset + 500]
        placeholders = ",".join("?" for _ in chunk)
        for row in conn.execute(
            f"SELECT batch_id,payload FROM quarantine_tests WHERE batch_id IN ({placeholders}) ORDER BY updated_at DESC,id",
            chunk,
        ):
            grouped.setdefault(row[0], []).append(json.loads(row[1]))
    return grouped


def related_by_test_ids(conn, table, test_ids, *, metadata=False):
    """Preserve each test's historical ordering without one query per test."""
    if table not in {"attachments", "reports"}:
        raise ValueError("不支持的关联记录")
    grouped = {}
    ids = list(dict.fromkeys(test_ids))
    projection = "payload"
    if metadata:
        projection = "json_remove(payload, '$.snapshot', '$.storageName', '$.previewStorageName')"
    removed = " AND COALESCE(json_extract(payload, '$.removed'),0)=0" if table == "attachments" else ""
    for offset in range(0, len(ids), 500):
        chunk = ids[offset : offset + 500]
        marks = ",".join("?" for _ in chunk)
        for row in conn.execute(
            f"SELECT test_id,{projection} FROM quarantine_{table} WHERE test_id IN ({marks}){removed} "
            "ORDER BY updated_at DESC,id",
            chunk,
        ):
            grouped.setdefault(row[0], []).append(json.loads(row[1]))
    return grouped


def batches_for_intake_ids(conn, intake_ids):
    ids = list(dict.fromkeys(value for value in intake_ids if value))
    if not ids:
        return []
    # A page is bounded; chunking also keeps compatibility with SQLite variable limits.
    found = {}
    for offset in range(0, len(ids), 500):
        chunk = ids[offset : offset + 500]
        placeholders = ",".join("?" for _ in chunk)
        for row in conn.execute(
            f"""SELECT id,payload,updated_at FROM quarantine_batches b
                WHERE EXISTS (SELECT 1 FROM json_each(b.payload, '$.sources') s
                              WHERE json_extract(s.value, '$.intakeId') IN ({placeholders}))""",
            chunk,
        ):
            found[row[0]] = (row[2], json.loads(row[1]))
    rows = sorted(found.values(), key=lambda pair: pair[1]["id"])
    rows.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in rows]


def save(conn, table, item, *, create=False):
    payload = json.dumps(item, ensure_ascii=False)
    if not create:
        conn.execute(
            f"UPDATE quarantine_{table} SET payload=?, updated_at=? WHERE id=?",
            (payload, item["updatedAt"], item["id"]),
        )
        return
    fields, values = ["id", "payload", "updated_at"], [item["id"], payload, item["updatedAt"]]
    if table == "tests":
        fields.append("batch_id")
        values.append(item["batchId"])
    if table in {"reports", "attachments"}:
        fields.append("test_id")
        values.append(item["testId"])
    if table == "reports":
        fields.append("version")
        values.append(item["version"])
    conn.execute(
        f"INSERT INTO quarantine_{table} ({','.join(fields)}) VALUES ({','.join('?' for _ in fields)})", values
    )


def delete(conn, table, entity_id):
    conn.execute(f"DELETE FROM quarantine_{table} WHERE id=?", (entity_id,))


def intake(conn, entity_id):
    row = conn.execute("SELECT payload FROM intake_batches WHERE id=?", (entity_id,)).fetchone()
    if not row:
        raise ValueError("选择的到货批次不存在")
    return json.loads(row[0])


def supplier_options(conn):
    from server_app.domains.intake.strain_standard import abbreviate_supplier

    names = {
        abbreviate_supplier(str(row[0] or ""))
        for row in conn.execute("SELECT DISTINCT json_extract(payload, '$.supplier') FROM intake_batches")
    }
    names.update(s["supplier"] for b in all_items(conn, "batches") for s in b["sources"])
    return sorted(name for name in names if name)


def batch_number_exists(conn, batch_no, exclude_id=""):
    return bool(
        conn.execute(
            """SELECT 1 FROM quarantine_batches
               WHERE lower(COALESCE(json_extract(payload, '$.batchNo'), json_extract(payload, '$.name'))) = lower(?)
                 AND id != ?
               LIMIT 1""",
            (batch_no, exclude_id),
        ).fetchone()
    )


def list_page(conn, table, params):
    limit = min(200, max(1, int(params.get("limit", 30))))
    offset = max(0, int(params.get("offset", 0)))
    base, date_projection, count_query = "", "", ""
    if table == "batches":
        source, order = "quarantine_batches", "updated_at DESC, id"
        where = "instr(lower(json_extract(payload, '$.name')), lower(?)) > 0"
        args = [params.get("search", "")]
        state = params.get("state", "")
        if state not in {"", "open", "completed"}:
            raise ValueError("检疫状态无效")
        if state:
            where += " AND COALESCE(json_extract(payload, '$.completedAt'), '') " + (
                "!= ''" if state == "completed" else "= ''"
            )

        method = params.get("method", "")
        if method:
            if method not in {"parasite", "pcr", "elisa", "elisa_mouse", "elisa_rat"}:
                raise ValueError("不支持的检测类型")
            methods = ("elisa_mouse", "elisa_rat") if method == "elisa" else (method,)
            placeholders = ",".join("?" for _ in methods)
            where += f""" AND EXISTS (
                SELECT 1 FROM quarantine_tests t
                WHERE t.batch_id = quarantine_batches.id
                  AND json_extract(t.payload, '$.method') IN ({placeholders})
            )"""
            args.extend(methods)
    else:
        received = "json_extract(payload, '$.status')='received'"
        actual = "trim(json_extract(r.value,'$.actualReceiptDate'))"
        original = "trim(json_extract(payload,'$.intakeDate'))"
        base = f"""WITH received_dates AS MATERIALIZED (
            SELECT id, payload, CASE WHEN {sql_valid_date(original)} THEN {original} END original_date,
                (SELECT min({actual}) FROM json_each(payload, '$.receipts') r
                 WHERE r.type='object' AND {sql_valid_date(actual)}) actual_date
             FROM intake_batches WHERE {received}
        ), received AS (
            SELECT *, COALESCE(actual_date, original_date, '') receipt_date FROM received_dates
        ) """
        source, order = "received", "receipt_date DESC, id"
        date_projection = """, receipt_date,
            CASE WHEN actual_date IS NOT NULL THEN 'actual'
                 WHEN original_date IS NOT NULL THEN 'original' ELSE 'missing' END"""
        start, end = params.get("dateFrom", ""), params.get("dateTo", "")
        where = "1=1"
        args = []
        if start or end:
            where += " AND receipt_date != ''"
        for operator, value in ((">=", start), ("<=", end)):
            if value:
                where += f" AND receipt_date {operator} ?"
                args.append(value)
        state = params.get("state", "pending")
        if state == "pending":
            # Build the covered ID set once instead of scanning every source for each intake.
            # Manual sources may omit intakeId; exclude NULL so NOT IN retains uncovered rows.
            where += """ AND id NOT IN (
                SELECT json_extract(s.value, '$.intakeId')
                FROM quarantine_batches q, json_each(q.payload, '$.sources') s
                WHERE json_extract(s.value, '$.intakeId') IS NOT NULL
            )"""
        if not (start or end):
            # Dates still determine the page order, but every received row qualifies for the date-free count.
            count_query = f"SELECT COUNT(*) FROM intake_batches WHERE {received} AND {where}"
    total = conn.execute(count_query or f"{base}SELECT COUNT(*) FROM {source} WHERE {where}", args).fetchone()[0]
    projection = "payload"
    decode = json.loads
    if table != "batches" and params.get("view") == "summary":
        from server_app.repositories.intake_summaries import decode_summary
        from server_app.repositories.intake_summaries import projection as intake_projection

        projection = intake_projection()
        decode = decode_summary
    items = []
    for row in conn.execute(
        f"{base}SELECT {projection}{date_projection} FROM {source} WHERE {where} ORDER BY {order} LIMIT ? OFFSET ?",
        [*args, limit, offset],
    ):
        item = decode(row[0])
        if date_projection:
            item.update(receiptDate=row[1], receiptDateSource=row[2])
        items.append(item)
    if table == "batches" and items:
        by_id = {item["id"]: item for item in items}
        for item in items:
            item.update(recordCount=0, issuedCount=0, methods=[])
        marks = ",".join("?" for _ in items)
        for row in conn.execute(
            f"SELECT batch_id, json_extract(payload, '$.state'), json_extract(payload, '$.method') "
            f"FROM quarantine_tests WHERE batch_id IN ({marks})",
            list(by_id),
        ):
            batch = by_id[row[0]]
            batch["recordCount"] += 1
            batch["issuedCount"] += int(row[1] == "issued")
            if row[2] not in batch["methods"]:
                batch["methods"].append(row[2])
    if table != "batches":
        from .workflow import decorate_intakes

        decorate_intakes(conn, items)
    return {
        "items": items,
        "page": {"limit": limit, "offset": offset, "total": total, "hasMore": offset + limit < total},
    }
