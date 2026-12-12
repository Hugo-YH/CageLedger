"""Compile structured business queries against trusted read projections."""

import json
import math
import re
import sqlite3
from contextlib import closing, contextmanager
from datetime import date
from pathlib import Path
from time import monotonic

from server_app.config import DB_PATH
from server_app.domains.intake.animal_species import canonical_species
from server_app.repositories.person_names import split_person_names
from server_app.shared.money_fields import exact_cents

from .arrival_records import read_arrival_page
from .catalog import DATASETS
from .enum_filters import metadata as enum_metadata
from .feeding_fee import FEEDING_FEE_DATASET, feeding_fee_rows
from .model import DEFAULT_ROWS, Field, QueryError, QueryLimitError
from .paging import display_page_size, read_reference, remember_query
from .read_catalog import bind_read_access, visible_catalog
from .settings import require_access, require_account

DATASETS = {**DATASETS, "feeding_fee_monthly": FEEDING_FEE_DATASET}
MAX_ROWS = 100
MAX_RESULT_BYTES = 256 * 1024
QUERY_SECONDS = 5
MAX_COLUMNS = 16
MAX_FILTERS = 12
MAX_RELATION_DEPTH = 3
MAX_JOINS = 8
MAX_OFFSET = 100_000
NUMERIC = {"integer", "number", "money"}
COMPARISONS = {"eq": "=", "ne": "<>", "lt": "<", "lte": "<=", "gt": ">", "gte": ">="}
METRICS = {"sum", "count", "countDistinct", "countMissing", "min", "max"}
REQUEST_KEYS = {
    "dataset",
    "select",
    "filters",
    "whereRelated",
    "groupBy",
    "metrics",
    "orderBy",
    "limit",
    "offset",
    "extreme",
}


def _describe_relation(name, relation, catalog):
    entry = {"key": name, "dataset": relation.dataset, "many": relation.many}
    target = catalog.get(relation.dataset)
    if target and not relation.many:
        for field in ("name", "displayName", "batchNo", "documentNumber", "title", "code"):
            if field in target.fields:
                entry["displayField"] = f"{name}.{field}"
                break
    return entry


def describe_catalog(actor, *, database_path=None):
    with authorized_snapshot(actor, database_path=database_path) as (_, _, access):
        catalog = visible_catalog(DATASETS, access)
    return {
        "datasets": [
            {
                "id": name,
                "label": spec.label,
                "grain": spec.grain,
                "description": spec.description,
                "fields": [
                    {"key": key, "label": field.label, "type": field.kind, **enum_metadata(name, key)}
                    for key, field in spec.fields.items()
                ],
                "relations": [_describe_relation(key, relation, catalog) for key, relation in spec.relations.items()],
            }
            for name, spec in sorted(catalog.items())
        ],
        "limit": {"default": DEFAULT_ROWS, "max": MAX_ROWS},
    }


def _identifier(value):
    return '"' + value.replace('"', '""') + '"'


def _object(value, allowed, label, required=()):
    if not isinstance(value, dict) or value.keys() - allowed or not set(required).issubset(value):
        raise QueryError(f"{label}格式无效")
    return value


def _string(value, label, size=256):
    if not isinstance(value, str) or not value.strip() or len(value) > size:
        raise QueryError(f"{label}格式无效")
    return value


def _array(value, maximum, label):
    if not isinstance(value, list) or len(value) > maximum:
        raise QueryError(f"{label}数量或格式无效")
    return value


def _integer(value, minimum, maximum, label):
    if type(value) is not int or not minimum <= value <= maximum:
        raise QueryError(f"{label}必须是 {minimum} 至 {maximum} 的整数")
    return value


def _value(field, value):
    kind = field.kind
    if kind == "money":
        if type(value) not in (float, int, str) or (
            isinstance(value, str) and not re.fullmatch(r"[+-]?[0-9]{1,16}(?:\.[0-9]{1,2})?", value)
        ):
            raise QueryError("金额格式无效")
        amount = exact_cents(value)
        if amount is None:
            raise QueryError("金额精度或范围无效")
        return amount
    if kind == "integer":
        return _integer(value, -(1 << 53), 1 << 53, "数值")
    if kind == "number":
        if type(value) not in (int, float) or abs(value) > 1 << 53 or not math.isfinite(value):
            raise QueryError("数值格式无效")
        return value
    if kind == "boolean":
        if type(value) is not bool:
            raise QueryError("布尔值格式无效")
        return int(value)
    if not isinstance(value, str) or len(value) > 256:
        raise QueryError("字段值格式无效")
    try:
        if kind == "month":
            if not re.fullmatch(r"[0-9]{4}-[0-9]{2}", value):
                raise ValueError
            date.fromisoformat(value + "-01")
        if kind == "date":
            if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
                raise ValueError
            date.fromisoformat(value)
    except ValueError as exc:
        raise QueryError("日期或月份格式无效") from exc
    return value


class Fields:
    """Resolve permitted fields and to-one joins without multiplying the base rows."""

    def __init__(self, spec, datasets, alias="base"):
        self.spec = spec
        self.datasets = datasets
        self.alias = alias
        self.joins = {}

    def get(self, name):
        parts = _string(name, "字段", 128).split(".")
        if len(parts) > MAX_RELATION_DEPTH + 1:
            raise QueryError("查询关联层级超出限制")
        spec, alias = self.spec, self.alias
        for index, part in enumerate(parts[:-1]):
            relation, remote = self.relation(spec, part)
            if relation.many:
                raise QueryError("一对多关联可用于筛选，查询明细时请从关联数据集发起")
            path = tuple(parts[: index + 1])
            if path not in self.joins:
                if len(self.joins) >= MAX_JOINS:
                    raise QueryError("查询关联数量超出限制")
                dest = f"{self.alias}_j{len(self.joins)}"
                condition = self.relation_condition(alias, dest, relation)
                self.joins[path] = (dest, f"LEFT JOIN ({remote.source}) {dest} ON {condition}")
            alias = self.joins[path][0]
            spec = remote
        field = spec.fields.get(parts[-1])
        if field is None:
            raise QueryError("查询字段未登记")
        return f"{alias}.{_identifier(parts[-1])}", field

    def relation(self, spec, name):
        relation = spec.relations.get(_string(name, "关联", 64))
        remote = self.datasets.get(relation.dataset) if relation else None
        if remote is None or not remote.source:
            raise QueryError("查询关联未登记")
        return relation, remote

    @staticmethod
    def relation_condition(left, right, relation):
        return " AND ".join(
            f"{left}.{_identifier(local)} = {right}.{_identifier(remote)}"
            for local, remote in zip(relation.local, relation.remote, strict=True)
        )

    def join_sql(self):
        return " ".join(join for _, join in self.joins.values())


def _filters(items, fields):
    predicates, params = [], []
    for item in _array(items, MAX_FILTERS, "筛选条件"):
        _object(item, {"field", "op", "value"}, "筛选条件", ("field", "op"))
        expr, field = fields.get(item["field"])
        # Historic date columns can contain an empty string. Range, IS NULL,
        # and not-null predicates must agree with the date aggregate's missing count.
        if field.kind in {"month", "date"}:
            expr = f"NULLIF({expr}, '')"
        op = _string(item["op"], "筛选运算", 24)
        value = item.get("value")
        if op in ("isNull", "notNull") and "value" not in item:
            predicates.append(f"{expr} IS {'NOT ' if op == 'notNull' else ''}NULL")
        elif op == "during" and (field.kind == "date" or field.label.endswith("时间")):
            bounds = _array(value, 2, "业务日期范围")
            if len(bounds) != 2:
                raise QueryError("业务日期范围需包含起止日")
            date_field = Field("业务日期", "date")
            start, end = (None if bound is None else _value(date_field, bound) for bound in bounds)
            if start is None and end is None:
                raise QueryError("业务日期范围至少需要一端")
            # Timestamp records carry offsets; SQLite normalizes them to UTC first.
            day = expr if field.kind == "date" else f"date({expr}, '+8 hours')"
            if start is None or end is None:
                predicates.append(f"{day} {'<=' if start is None else '>='} ?")
                params.append(end if start is None else start)
            else:
                if start > end:
                    raise QueryError("业务日期范围的起日不能晚于止日")
                predicates.append(f"{day} BETWEEN ? AND ?")
                params.extend([start, end])
        elif op in COMPARISONS:
            predicates.append(f"{expr} {COMPARISONS[op]} ?")
            params.append(_value(field, value))
        elif op == "in":
            options = _array(value, 32, "匹配值")
            if not options:
                raise QueryError("匹配值不能为空")
            predicates.append(f"{expr} IN ({','.join('?' for _ in options)})")
            params.extend(_value(field, entry) for entry in options)
        elif op == "contains" and field.kind in {"text", "people"}:
            predicates.append(f"instr({expr}, ?) > 0")
            params.append(_string(value, "匹配内容"))
        elif op == "person" and field.kind == "people":
            predicates.append(f"assistant_has_person({expr}, ?) = 1")
            params.append(_string(value, "人员姓名").strip())
        else:
            raise QueryError("字段不支持该筛选运算")
    return predicates, params


def _related(items, fields):
    predicates, params = [], []
    for index, item in enumerate(_array(items, 4, "关联筛选")):
        _object(item, {"relation", "filters"}, "关联筛选", ("relation",))
        relation, remote = fields.relation(fields.spec, item["relation"])
        child = Fields(remote, fields.datasets, f"related{index}")
        conditions, values = _filters(item.get("filters", []), child)
        conditions.insert(0, Fields.relation_condition(fields.alias, child.alias, relation))
        predicates.append(
            f"EXISTS (SELECT 1 FROM ({remote.source}) {child.alias} "
            f"{child.join_sql()} WHERE {' AND '.join(conditions)})"
        )
        params.extend(values)
    return predicates, params


def _projection(names, fields, label):
    result = {}
    for name in _array(names, MAX_COLUMNS, label):
        expr, field = fields.get(name)
        if name in result:
            raise QueryError(f"{label}字段重复")
        result[name] = (expr, field)
    return result


def _metrics(items, fields, output):
    for item in _array(items, MAX_COLUMNS, "统计指标"):
        _object(item, {"op", "field", "as"}, "统计指标", ("op", "as"))
        op = _string(item["op"], "统计运算", 24)
        name = _string(item["as"], "统计列名称", 64)
        if op not in METRICS or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", name):
            raise QueryError("统计指标或列名称无效")
        if any(existing.casefold() == name.casefold() for existing in output):
            raise QueryError("统计列名称重复")
        expr, field = fields.get(item["field"]) if "field" in item else ("*", Field(""))
        # Raw timestamps may carry different UTC offsets. Chronological MIN/MAX
        # and their missing-value probe must compare the same Shanghai instant.
        if op in {"min", "max", "countMissing"} and field.label.endswith("时间"):
            expr = f"strftime('%Y-%m-%dT%H:%M:%f+08:00', {expr}, '+8 hours')"
        elif op in {"min", "max", "countMissing"} and field.kind == "date":
            expr = f"NULLIF({expr}, '')"
        if ("field" not in item and op != "count") or (op == "sum" and field.kind not in NUMERIC):
            raise QueryError("字段不支持该统计运算")
        label = {
            "sum": "合计",
            "count": "计数",
            "countDistinct": "去重计数",
            "countMissing": "缺项计数",
            "min": "最小值",
            "max": "最大值",
        }[op]
        if op == "countDistinct":
            metric, kind = f"COUNT(DISTINCT {expr})", "integer"
        elif op == "count":
            metric, kind = f"COUNT({expr})", "integer"
        elif op == "countMissing":
            metric, kind = f"COUNT(*) - COUNT({expr})", "integer"
        else:
            metric, kind = f"{op.upper()}({expr})", field.kind
            # A monetary total is usable only if all contributing rows have that amount.
            if kind == "money":
                metric = f"CASE WHEN COUNT({expr}) = COUNT(*) THEN {metric} END"
        output[name] = (metric, Field(f"{field.label}{label}", kind))


def _ordering(items, fields, output, aggregated, group_names):
    sort = []
    seen = set()
    for order in _array(items, 8, "排序条件"):
        _object(order, {"field", "direction"}, "排序条件", ("field",))
        name = _string(order["field"], "排序字段", 128)
        direction = _string(order.get("direction", "asc"), "排序方向", 4)
        if direction not in {"asc", "desc"} or name in seen:
            raise QueryError("排序条件无效")
        if name in output:
            expr = _identifier(name)
        elif aggregated:
            raise QueryError("汇总查询只能按结果列排序")
        else:
            expr, _ = fields.get(name)
        sort.append(f"{expr} {direction}")
        seen.add(name)
    defaults = group_names if aggregated else fields.spec.key
    sort.extend(_identifier(name) if aggregated else fields.get(name)[0] for name in defaults if name not in seen)
    return f"ORDER BY {', '.join(sort)}" if sort else ""


class Query:
    def __init__(self, request, datasets=DATASETS):
        _object(request, REQUEST_KEYS, "查询", ("dataset",))
        self.request = request
        self.name = _string(request["dataset"], "数据集", 64)
        self.spec = datasets.get(self.name)
        if self.spec is None:
            if self.name in DATASETS:
                raise PermissionError("该数据集不在当前账号的助手查询范围内")
            raise QueryError("查询数据集未登记")
        self.limit = _integer(request.get("limit", DEFAULT_ROWS), 1, MAX_ROWS, "分页条数")
        self.offset = _integer(request.get("offset", 0), 0, MAX_OFFSET, "分页偏移")
        fields = Fields(self.spec, datasets)
        self.filters = request.get("filters", [])
        filters, params = _filters(self.filters, fields)
        related, related_params = _related(request.get("whereRelated", []), fields)
        group = _projection(request.get("groupBy", []), fields, "分组")
        metrics = request.get("metrics", [])
        _array(metrics, MAX_COLUMNS, "统计指标")
        aggregated = bool(group or metrics)
        if aggregated and "select" in request:
            raise QueryError("汇总查询使用分组和统计指标指定输出字段")
        self.output = (
            group.copy() if aggregated else _projection(request.get("select", list(self.spec.key)), fields, "结果列")
        )
        _metrics(metrics, fields, self.output)
        if not self.output or len(self.output) > MAX_COLUMNS:
            raise QueryError("结果列数量无效")
        sort = _ordering(request.get("orderBy", []), fields, self.output, aggregated, group)
        projection = [f"{expr} AS {_identifier(name)}" for name, (expr, _) in self.output.items()]
        self.target = None if aggregated else self.spec.target
        self.record_key_sql = (
            []
            if aggregated
            else [
                f"{fields.get(name)[0]} AS {_identifier(f'__record{index}')}"
                for index, name in enumerate(self.spec.key)
            ]
        )
        if self.target:
            projection.extend(
                f"{fields.get(column)[0]} AS {_identifier(f'__target{index}')}"
                for index, column in enumerate(self.target[1].values())
            )
        # Compare all visible rows before paging, preserving equal dates. The
        # same room/actor projections and bound WHERE predicates feed the window.
        self.extreme_projection = None
        if "extreme" in request:
            extreme = request["extreme"]
            _object(extreme, {"field", "op"}, "并列日期", ("field", "op"))
            op = _string(extreme["op"], "日期极值", 3)
            if aggregated or request.get("orderBy") or op not in {"min", "max"}:
                raise QueryError("并列日期只支持按最早或最晚日期列出明细")
            expr, kind = fields.get(extreme["field"])
            if kind.kind != "date" and not kind.label.endswith("时间"):
                raise QueryError("并列日期需使用业务日期字段")
            rank_value = f"julianday({expr})"
            self.extreme_projection = f"{rank_value} AS __dateValue, {op.upper()}({rank_value}) OVER () AS __extreme"
        where = f"WHERE {' AND '.join(filters + related)}" if filters or related else ""
        group_sql = f"GROUP BY {', '.join(value[0] for value in group.values())}" if group else ""
        self.row_scope = f"{fields.alias} {fields.join_sql()} {where}"
        self.sql_suffix = f"{self.row_scope} {group_sql} {sort} LIMIT ? OFFSET ?"
        self.projection = ", ".join(projection)
        self.params = [*params, *related_params, self.limit + 1, self.offset]

    def execute(self, conn, check_deadline, fee_sources, *, record_keys=None, page_size=None):
        limit = self.limit if page_size is None else page_size
        source, params = self.spec.source, self.params
        if limit != self.limit:
            params = [*self.params[:-2], limit + 1, self.offset]
        if self.name == "feeding_fee_monthly":
            projected = ", ".join(f"value ->> '$.{name}' AS {_identifier(name)}" for name in self.spec.fields)
            source = f"SELECT {projected} FROM json_each(?)"
            scopes = [item for item in self.filters if item["field"] in {"month", "pi"}]
            scope_key = json.dumps(scopes, ensure_ascii=False, sort_keys=True)
            if scope_key not in fee_sources:
                fee_sources[scope_key] = json.dumps(feeding_fee_rows(conn, scopes, check_deadline), ensure_ascii=False)
            params = [fee_sources[scope_key], *params]
        projection = ", ".join([self.projection, *self.record_key_sql]) if record_keys is not None else self.projection
        if self.extreme_projection:
            inner = ", ".join([self.projection, *self.record_key_sql, self.extreme_projection])
            keys = ", ".join(_identifier(f"__record{i}") for i in range(len(self.spec.key)))
            sql = (
                f"SELECT *, COUNT(*) OVER () AS __matchedCount FROM (SELECT {inner} FROM ({source}) {self.row_scope}) "
                f"WHERE __dateValue = __extreme ORDER BY {keys} LIMIT ? OFFSET ?"
            )
        else:
            sql = f"SELECT {projection} FROM ({source}) {self.sql_suffix}"
        cursor = conn.execute(sql, params)
        columns = [{"key": name, "label": field.label, "type": field.kind} for name, (_, field) in self.output.items()]
        rows, targets, size = [], [], 0
        has_more = False
        matched_count = None
        for record in cursor:
            check_deadline()
            if len(rows) == limit:
                has_more = True
                break
            if self.extreme_projection:
                matched_count = record["__matchedCount"]
            values = {name: _display_value(record[name], field.kind) for name, (_, field) in self.output.items()}
            target = None
            if self.target:
                view, mapping = self.target
                identifiers = {
                    key: record[f"__target{index}"]
                    for index, key in enumerate(mapping)
                    if record[f"__target{index}"] not in (None, "")
                }
                if identifiers or not mapping:
                    target = {"view": view, **identifiers}
            size += len(json.dumps([values, target], ensure_ascii=False, allow_nan=False).encode())
            if size > MAX_RESULT_BYTES:
                raise QueryLimitError("查询结果超过大小限制，请缩小条件或减少结果列")
            rows.append(values)
            if record_keys is not None and self.record_key_sql:
                record_keys.append(tuple(record[f"__record{i}"] for i in range(len(self.record_key_sql))))
            targets.append(target)
        next_offset = self.offset + limit
        return {
            "dataset": self.name,
            "label": self.spec.label,
            "grain": self.spec.grain,
            "columns": columns,
            "rows": rows,
            **({"matchedCount": matched_count} if matched_count is not None else {}),
            **({"targets": targets} if self.target else {}),
            "nextOffset": next_offset if has_more and next_offset <= MAX_OFFSET else None,
        }


def _display_value(value, kind):
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if value is None:
        return None
    if kind == "money":
        return value / 100
    return bool(value) if kind == "boolean" else value


@contextmanager
def _open_read_only(database_path):
    deadline = monotonic() + QUERY_SECONDS

    def check_deadline():
        if monotonic() >= deadline:
            raise QueryLimitError("查询超时，请缩小日期、房间或项目范围")

    uri = Path(database_path).resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=0.5)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA query_only=ON")
        conn.create_function(
            "assistant_has_person",
            2,
            lambda names, name: int(isinstance(names, str) and name in split_person_names(names)),
            deterministic=True,
        )
        conn.create_function("assistant_animal_species", 1, canonical_species, deterministic=True)
        conn.set_progress_handler(lambda: int(monotonic() >= deadline), 1000)
        conn.execute("BEGIN")
        try:
            yield conn, check_deadline
        except sqlite3.OperationalError as error:
            check_deadline()
            if error.sqlite_errorcode in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise QueryLimitError("数据库暂时繁忙，请稍后重试") from error
            raise


@contextmanager
def authorized_snapshot(actor, *, database_path=None):
    require_account(actor)
    with _open_read_only(database_path or DB_PATH) as (conn, check_deadline):
        access = require_access(conn, actor)
        bind_read_access(conn, access)
        yield conn, check_deadline, access


def authorize_use(actor, *, database_path=None):
    with authorized_snapshot(actor, database_path=database_path):
        pass


def record_result(result, keys, access, *, balance_period=None):
    if keys and len(keys) == len(result["rows"]):
        request = {"dataset": result["dataset"]}
        if balance_period:
            request["balancePeriod"] = balance_period
        token = remember_query(request, access, None, record_keys=keys)
        if token:
            result["reference"] = token
    return result


def execute_pageable(query, conn, check_deadline, fee_sources, access, *, present=None, page_request=None):
    keys = []
    limit = query.limit if "limit" in query.request else display_page_size.get(query.limit)
    result = query.execute(conn, check_deadline, fee_sources, record_keys=keys, page_size=limit)
    if present is not None:
        result = present(result)
    if result["nextOffset"] is not None:
        request = query.request if page_request is None else page_request
        if token := remember_query({**request, "limit": limit}, access, present):
            result["page"] = {"token": token, "offset": query.offset, "previousOffset": None}
    return record_result(result, keys, access)


def in_room(request, room_id):
    if room_id is None:
        return request
    _object(request, REQUEST_KEYS, "查询", ("dataset",))
    dataset = _string(request["dataset"], "数据集", 64)
    spec = DATASETS.get(dataset)
    if not spec:
        raise QueryError("查询数据集未登记")
    field = "id" if dataset == "rooms" else "roomId"
    if field not in spec.fields:
        links = [
            f"{key}.roomId"
            for key, rel in spec.relations.items()
            if not rel.many and "roomId" in DATASETS[rel.dataset].fields
        ]
        field = links[0] if len(links) == 1 else None
    if not field:
        raise QueryError("这类记录无法按饲养间筛选，请移除当前饲养间范围后查询。")
    filters = _array(request.get("filters", []), MAX_FILTERS, "筛选条件")
    return {**request, "filters": [*filters, {"field": field, "op": "eq", "value": room_id}]}


def run_queries(
    actor,
    requests,
    *,
    database_path=None,
    progress=None,
    room_id=None,
    expected_access=None,
    page_requests=None,
    before_read=None,
):
    with authorized_snapshot(actor, database_path=database_path) as (conn, check_deadline, access):
        if expected_access is not None and access != expected_access:
            raise PermissionError("查询数据范围已变化，请重新提问。")
        catalog = visible_catalog(DATASETS, access)
        queries = [Query(in_room(request, room_id), catalog) for request in _array(requests, 4, "查询")]
        if progress is not None:
            labels = "、".join(dict.fromkeys(query.spec.label for query in queries))
            progress("read_business_data", f"读取{labels}记录")
        if before_read is not None:
            before_read(conn, check_deadline, access, catalog, queries)
        fee_sources = {}
        # Only the public metric projection may change on later pages. Keep all
        # predicates, including the authorized room restriction, from execution.
        pages = [None] * len(queries)
        if page_requests is not None:
            for index, (query, requested) in enumerate(zip(queries, page_requests, strict=True)):
                if requested.get("metrics") != query.request.get("metrics"):
                    pages[index] = {**query.request, "metrics": requested.get("metrics", [])}
        return [
            execute_pageable(query, conn, check_deadline, fee_sources, access, page_request=page)
            for query, page in zip(queries, pages, strict=True)
        ]


def query_data(actor, request, *, database_path=None):
    return run_queries(actor, [request], database_path=database_path)[0]


def query_page(actor, body, *, database_path=None):
    _object(body, {"token", "offset"}, "分页请求", ("token", "offset"))
    offset = _integer(body["offset"], 0, MAX_OFFSET, "分页偏移")
    with authorized_snapshot(actor, database_path=database_path) as (conn, check_deadline, access):
        reference = read_reference(body["token"], access)
        if reference.record_keys:
            raise QueryError("请使用查询的分页标识")
        request = json.loads(reference.request_json)
        start, limit = request.get("offset", 0), request.get("limit", DEFAULT_ROWS)
        if offset < start or (offset - start) % limit:
            raise QueryError("分页偏移不属于原查询")
        keys = []
        if "recordChain" in request:
            from .chain_records import read_chain_page

            result = read_chain_page(conn, check_deadline, access, request["recordChain"], offset, limit)
        elif "roomArrivals" in request:
            result = read_arrival_page(conn, check_deadline, access, request["roomArrivals"], offset, limit)
        else:
            query = Query({**request, "offset": offset}, visible_catalog(DATASETS, access))
            result = query.execute(conn, check_deadline, {}, record_keys=keys)
            if reference.present is not None:
                result = reference.present(result)
        if result["nextOffset"] is not None and result["nextOffset"] > MAX_OFFSET:
            result["nextOffset"] = None
        result["page"] = {
            "token": body["token"],
            "offset": offset,
            "previousOffset": offset - limit if offset > start else None,
        }
        return record_result(result, keys, access)
