"""Monthly feeding fees using the canonical calculator and issued bill snapshots."""

from dataclasses import dataclass
from datetime import date
from itertools import chain
from math import isfinite

from server_app.domains.billing.allowance import billing_free_cages_for_pi, normalize_principal_type
from server_app.domains.billing.frozen import frozen_statements
from server_app.domains.billing.statements import quantity_sheet_statement_lines
from server_app.domains.iacuc.rules import is_valid_iacuc_number, normalize_iacuc_number
from server_app.domains.workflow.constants import FROZEN_WORKFLOW_STATUSES
from server_app.repositories.application_context import applications_for_iacucs
from server_app.repositories.billing_candidate_batches import candidate_room_payloads, quantity_sheet_payloads_many
from server_app.repositories.person_names import split_person_names
from server_app.repositories.quantity_sheets import list_quantity_sheets_by_month_pi
from server_app.shared import clean_text
from server_app.shared.money_fields import exact_cents, money_sum

from .model import Dataset, Field, QueryError, QueryLimitError

MAX_MONTHS = 24
MAX_GROUPS = 300
FROZEN_SOURCE = "pi_merged_quantity_sheet"
SOURCE_ERRORS = (AttributeError, KeyError, TypeError, ValueError, OverflowError)

FEEDING_FEE_DATASET = Dataset(
    "月度饲养费",
    "每行一个月份和原始项目负责人组合",
    "",
    {
        "month": Field("月份", "month"),
        "pi": Field("项目负责人组合", "people"),
        "grossAmount": Field("产生饲养费", "money"),
        "supportAmount": Field("单位支持金额", "money"),
        "payableAmount": Field("应缴饲养费", "money"),
        "status": Field("金额状态"),
        "source": Field("金额来源"),
        "statementId": Field("账单快照 ID"),
        "workflowId": Field("单据跟踪 ID"),
    },
    key=("month", "pi"),
    target=("workflow-center", {"workflowId": "workflowId"}),
    description=(
        "仅饲养费。月份条件须限定至多 24 个月。人员可用 person 精确匹配，仍按原始负责人组合出账。"
        "ready 表示金额齐全，partial 表示缺少部分历史明细，error 表示需核查，no_record 表示该月没有匹配记录。"
        "frozen 是已发起账单的冻结快照，live 是数量统计表实时核算。"
        "按物种查饲养费使用 feeding_fee 标准意图中的 species，由后端按已分配的逐日费用明细核算。"
    ),
)


def _month_index(value):
    try:
        month = date.fromisoformat(value + "-01")
    except (TypeError, ValueError) as exc:
        raise QueryError("请使用 YYYY-MM 格式限定饲养费月份") from exc
    return month.year * 12 + month.month - 1


def _months(filters):
    exact, start, end = None, None, None
    for item in filters:
        if item["field"] != "month":
            continue
        op, value = item["op"], item.get("value")
        if op in {"eq", "in"}:
            options = {_month_index(month) for month in (value if op == "in" else [value])}
            exact = options if exact is None else exact & options
        elif op in {"gt", "gte"}:
            bound = _month_index(value) + (op == "gt")
            start = bound if start is None else max(start, bound)
        elif op in {"lt", "lte"}:
            bound = _month_index(value) - (op == "lt")
            end = bound if end is None else min(end, bound)
    if exact is not None:
        indexes = [
            index for index in sorted(exact) if (start is None or start <= index) and (end is None or index <= end)
        ]
    elif start is not None and end is not None:
        indexes = range(start, end + 1)
    else:
        raise QueryError("请指定月份、月份列表或起止月份来查询饲养费")
    if len(indexes) > MAX_MONTHS:
        raise QueryLimitError(f"一次最多查询 {MAX_MONTHS} 个饲养费月份")
    return [f"{index // 12:04d}-{index % 12 + 1:02d}" for index in indexes]


def _principal_filters(filters):
    exact, people = None, []
    for item in filters:
        if item["field"] != "pi":
            continue
        op, value = item["op"], item.get("value")
        if op in {"eq", "in"}:
            options = set(value if op == "in" else [value])
            exact = options if exact is None else exact & options
        elif op == "person":
            people.append(value.strip())
    if exact is not None and people:
        exact = {name for name in exact if set(people).issubset(split_person_names(name))}
    return exact, tuple(people)


def _keys(conn, months, principals, people, check_deadline, *, project=None):
    month_marks = ",".join("?" for _ in months)
    status_marks = ",".join("?" for _ in FROZEN_WORKFLOW_STATUSES)
    conditions, values = ["typeof(pi) = 'text'", "TRIM(pi) != ''"], []
    if principals is not None:
        conditions.append(f"pi IN ({','.join('?' for _ in principals)})")
        values.extend(sorted(principals))
    for person in people:
        conditions.append("instr(pi, ?) > 0")
        values.append(person)
    project_fields = ", iacuc, '[]' AS projects" if project else ""
    frozen_project_fields = (
        """, w.iacuc, CASE
            WHEN json_type(CASE WHEN json_valid(v.payload) THEN v.payload ELSE '{}' END, '$.statement.iacucs') = 'array'
                THEN json_extract(v.payload, '$.statement.iacucs')
            WHEN json_type(w.payload, '$.iacucs') = 'array' THEN json_extract(w.payload, '$.iacucs')
            ELSE '[]' END"""
        if project
        else ""
    )
    version_join = (
        "LEFT JOIN billing_statement_versions v ON v.id = w.current_version_id AND v.workflow_id = w.id"
        if project
        else ""
    )
    # Choose the same frozen source for a month and PI, even when the project is found on a live sheet.
    project_condition = (
        "HAVING MAX(iacuc = ? OR EXISTS (SELECT 1 FROM json_each(projects) p WHERE p.value = ?))" if project else ""
    )
    rows = conn.execute(
        f"""SELECT month, pi, MAX(frozen) AS frozen FROM (
                SELECT month, pi, 0 AS frozen {project_fields} FROM quantity_sheets WHERE month IN ({month_marks})
                UNION ALL
                SELECT w.month, json_extract(w.payload, '$.pi') AS pi, 1 AS frozen {frozen_project_fields}
                FROM billing_workflows w {version_join}
                WHERE w.month IN ({month_marks}) AND w.source_type = ? AND w.workflow_status IN ({status_marks})
            ) WHERE {" AND ".join(conditions)} GROUP BY month, pi {project_condition} ORDER BY month, pi""",
        [*months, *months, FROZEN_SOURCE, *FROZEN_WORKFLOW_STATUSES, *values, *([project, project] if project else [])],
    )
    result = {}
    people = set(people)
    for row in rows:
        check_deadline()
        if not people or people.issubset(split_person_names(row["pi"])):
            result[(row["month"], row["pi"])] = bool(row["frozen"])
            if len(result) > MAX_GROUPS:
                raise QueryLimitError(f"饲养费匹配超过 {MAX_GROUPS} 组，请缩小月份或负责人范围")
    return result


def fee_owner_projects(conn, months, person, group, project, check_deadline):
    """Find project links to pick a billing scope, independent of financial attribution."""
    month_marks = ",".join("?" for _ in months)
    status_marks = ",".join("?" for _ in FROZEN_WORKFLOW_STATUSES)
    conditions = ["typeof(owner) = 'text'", "instr(owner, ?) > 0"]
    args = [person]
    if group:
        conditions.append("pi = ?")
        args.append(group)
    if project:
        conditions.append("iacuc = ?")
        args.append(project)
    rows = conn.execute(
        f"""SELECT DISTINCT owner, iacuc FROM (
            SELECT owner, pi, iacuc FROM quantity_sheets WHERE month IN ({month_marks})
            UNION ALL
            SELECT owner, pi, iacuc FROM experiment_applications
            UNION ALL
            SELECT json_extract(w.payload, '$.owner'), json_extract(w.payload, '$.pi'),
                   CASE WHEN json_array_length(w.payload, '$.iacucs') = 1
                        THEN json_extract(w.payload, '$.iacucs[0]') END
            FROM billing_workflows w WHERE w.month IN ({month_marks}) AND w.source_type = ?
              AND w.workflow_status IN ({status_marks})
        ) WHERE {" AND ".join(conditions)} ORDER BY iacuc""",
        [*months, *months, FROZEN_SOURCE, *FROZEN_WORKFLOW_STATUSES, *args],
    )
    matched, unresolved, projects = False, False, set()
    for row in rows:
        check_deadline()
        if person in split_person_names(row["owner"]):
            matched = True
            code = normalize_iacuc_number(row["iacuc"])
            if 0 < len(code) <= 64 and is_valid_iacuc_number(code):
                projects.add(code)
            else:
                unresolved = True
            if len(projects) == 8:
                break
    return matched, sorted(projects), unresolved


def _read_snapshots(conn, keys, check_deadline):
    if not keys:
        return {}
    try:
        return frozen_statements(conn, keys, FROZEN_SOURCE)
    except SOURCE_ERRORS:
        snapshots = {}
        for key in keys:
            check_deadline()
            try:
                snapshots.update(frozen_statements(conn, [key], FROZEN_SOURCE))
            except SOURCE_ERRORS as exc:
                snapshots[key] = exc
        return snapshots


def _read_live_sheets(conn, keys, check_deadline):
    try:
        return quantity_sheet_payloads_many(conn, keys)
    except SOURCE_ERRORS:
        results = {}
        for month, pi in keys:
            check_deadline()
            try:
                results[(month, pi)] = list_quantity_sheets_by_month_pi(conn, month, pi)
            except SOURCE_ERRORS as exc:
                results[(month, pi)] = exc
        return results


def _cents(values):
    amounts = list(values)
    if any(type(value) not in (int, float) or not isfinite(value) for value in amounts):
        return None
    return exact_cents(money_sum(amounts))


def _breakdown_amounts(lines, payable, *, frozen):
    if not lines and (frozen or payable is None):
        return None, None
    entries = []
    for line in lines:
        breakdown = line.get("iacucBreakdown")
        if not isinstance(breakdown, list) or (not breakdown and line.get("amount") not in (0, None)):
            return None, None
        if any(not isinstance(entry, dict) for entry in breakdown):
            return None, None
        entries.extend(breakdown)
    if not entries and payable:
        return None, None
    return _cents(entry.get("amount") for entry in entries), _cents(entry.get("supportAmount") for entry in entries)


def _fee_row(key, source=None, *, lines=None, statement=None, status=None):
    if lines is None:
        payable = gross = support = None
    else:
        payable = _cents(
            [statement.get("totalAmount") if statement is not None else (lines[-1].get("cumulative") if lines else 0)]
        )
        gross, support = _breakdown_amounts(lines, payable, frozen=source == "frozen")
    return {
        "month": key[0],
        "pi": key[1],
        "grossAmount": gross,
        "supportAmount": support,
        "payableAmount": payable,
        "status": status or ("partial" if None in (gross, support, payable) else "ready"),
        "source": source,
        "statementId": (statement or {}).get("id"),
        "workflowId": (statement or {}).get("workflowId"),
    }


def _live_context(conn, sheets):
    return (
        candidate_room_payloads(conn, sheets),
        applications_for_iacucs(conn, [sheet.get("iacuc", "") for sheet in sheets]),
    )


@dataclass(frozen=True)
class FeeSource:
    source: str
    lines: list[dict] | None = None
    statement: dict | None = None
    sheets: list[dict] | None = None
    rooms: list[dict] | None = None


def _fee_sources(conn, keys, check_deadline):
    principals = None
    key_order = list(keys)
    for offset in range(0, len(key_order), 10):
        check_deadline()
        batch = key_order[offset : offset + 10]
        snapshots = _read_snapshots(conn, [key for key in batch if keys[key]], check_deadline)
        live_keys = [key for key in batch if not keys[key]]
        candidates = _read_live_sheets(conn, live_keys, check_deadline) if live_keys else {}
        sheets_by_key = {
            key: sheets
            for key, sheets in candidates.items()
            if isinstance(sheets, list)
            and sheets
            and all(isinstance(sheet, dict) and sheet.get("month") == key[0] for sheet in sheets)
        }
        if sheets_by_key and principals is None:
            principals = {
                clean_text(row["pi"]): normalize_principal_type(row["principal_type"])
                for row in conn.execute("SELECT pi, principal_type FROM principal_identities WHERE TRIM(pi) != ''")
            }
        context = None
        if sheets_by_key:
            try:
                context = _live_context(conn, list(chain.from_iterable(sheets_by_key.values())))
            except SOURCE_ERRORS:
                # Retry by billing group to avoid hiding unrelated valid amounts.
                pass
        for key in batch:
            check_deadline()
            source = "frozen" if keys[key] else "live"
            try:
                if source == "frozen":
                    snapshot = snapshots.get(key)
                    if snapshot is None or isinstance(snapshot, Exception):
                        yield key, FeeSource(source)
                        continue
                    statement, lines = snapshot
                    yield key, FeeSource(source, lines, statement)
                else:
                    sheets = sheets_by_key.get(key)
                    if not sheets:
                        yield key, FeeSource(source)
                        continue
                    rooms, applications = context if context is not None else _live_context(conn, sheets)
                    lines = quantity_sheet_statement_lines(
                        sheets, billing_free_cages_for_pi(principals, key[1]), rooms, applications
                    )
                    yield key, FeeSource(source, lines, sheets=sheets, rooms=rooms)
            except SOURCE_ERRORS:
                yield key, FeeSource(source)


def _calculated_rows(conn, keys, check_deadline):
    for key, evidence in _fee_sources(conn, keys, check_deadline):
        try:
            yield _fee_row(
                key,
                evidence.source,
                lines=evidence.lines,
                statement=evidence.statement,
                status="error" if evidence.lines is None else None,
            )
        except SOURCE_ERRORS:
            yield _fee_row(key, evidence.source, status="error")


def feeding_fee_rows(conn, filters, check_deadline):
    """Read bounded monthly PI groups. The query engine reapplies the complete filter set."""
    months = _months(filters)
    principals, people = _principal_filters(filters)
    if not months or principals == set():
        return []
    keys = _keys(conn, months, principals, people, check_deadline)
    result = list(_calculated_rows(conn, keys, check_deadline))
    # An exact group key or a unique individual match makes missing month rows meaningful.
    selected = principals if principals is not None else {pi for _, pi in keys} if people else set()
    if len(selected) == 1:
        pi = next(iter(selected))
        result.extend(_fee_row((month, pi), status="no_record") for month in months if (month, pi) not in keys)
    return sorted(result, key=lambda row: (row["month"], row["pi"]))
