"""Read and present the supported business metrics within one authorized snapshot."""

import json

from server_app.domains.iacuc.rules import is_valid_iacuc_number

from .fee_summary import build_fee_answer
from .model import QueryLimitError
from .query import MAX_RESULT_BYTES, Query, authorized_snapshot

ANIMAL_METRICS = [
    {"op": "sum", "field": "animalCount", "as": "recordedAnimals"},
    {"op": "countDistinct", "field": "slotId", "as": "activeCages"},
    {"op": "countMissing", "field": "animalCount", "as": "missingCages"},
]


def _condition(field, op, value):
    return {"field": field, "op": op, "value": value}


def _people(scope):
    result = [_condition("pi", "person", scope.person)]
    if scope.group:
        result.append(_condition("pi", "eq", scope.group))
    return result


def _animal_filters(scope):
    filters = [_condition("status", "eq", "active"), *_people(scope)]
    if scope.iacuc:
        filters.append(_condition("iacuc", "eq", scope.iacuc))
    return filters


def _run(conn, check_deadline, request):
    return Query(request).execute(conn, check_deadline, {})


def _option(label, **action):
    return {"label": label, "action": action}


def _clarify_person(conn, check_deadline, scope):
    rows = conn.execute("SELECT 1 FROM researchers WHERE name = ? LIMIT 2", (scope.person,)).fetchall()
    if len(rows) < 2 or scope.iacuc:
        return None
    filters = _animal_filters(scope) if scope.kind == "current_animals" else _people(scope)
    projects = _run(
        conn,
        check_deadline,
        {
            "dataset": "occupancies" if scope.kind == "current_animals" else "iacuc_projects",
            "filters": filters + [{"field": "iacuc", "op": "notNull"}],
            "groupBy": ["iacuc"],
            "limit": 8,
        },
    )
    return {
        "answer": f"实验人员目录中有多位「{scope.person}」。请先选择要查的 IACUC，或直接回复「只查」加编号。",
        "results": [],
        "context": scope.payload(),
        "followUps": [
            _option(f"只查 {row['iacuc']}", iacuc=row["iacuc"])
            for row in projects["rows"]
            if isinstance(row["iacuc"], str) and 0 < len(row["iacuc"]) <= 64 and is_valid_iacuc_number(row["iacuc"])
        ],
    }


def _animal_details(conn, check_deadline, filters, detail):
    if detail == "missing":
        result = _run(
            conn,
            check_deadline,
            {
                "dataset": "occupancies",
                "filters": [*filters, {"field": "animalCount", "op": "isNull"}],
                "select": ["pi", "room.name", "rack.name", "slot.code", "iacuc"],
            },
        )
        return {**result, "label": "未填写只数的在用笼位"}
    result = _run(
        conn,
        check_deadline,
        {
            "dataset": "occupancies",
            "filters": filters,
            "groupBy": ["pi", "roomId", "room.name"],
            "metrics": ANIMAL_METRICS,
        },
    )
    result["targets"] = [
        {"view": "cages", "roomId": row.pop("roomId")} if row.get("roomId") else None for row in result["rows"]
    ]
    result["columns"] = [column for column in result["columns"] if column["key"] != "roomId"]
    return {**result, "label": "按饲养间查看"}


def _animals(conn, check_deadline, scope, today):
    filters = _animal_filters(scope)
    result = _run(
        conn,
        check_deadline,
        {"dataset": "occupancies", "filters": filters, "groupBy": ["pi"], "metrics": ANIMAL_METRICS, "limit": 100},
    )
    if result["nextOffset"] is not None:
        return {
            "answer": "找到的负责人组合太多，请指定完整负责人组合或 IACUC 后再查。",
            "results": [],
        }
    groups = result["rows"]
    actions = [_option("按饲养间查看", detail="room")] if groups and scope.detail != "room" else []
    if scope.detail != "missing" and any(row["missingCages"] for row in groups):
        actions.append(_option("查看未填数量的笼位", detail="missing"))
    details = [_animal_details(conn, check_deadline, filters, scope.detail)] if groups and scope.detail else []
    if groups:
        details.append(result)
    return {
        "answer": "当前在养按在用笼位的登记只数统计。" if groups else "没有查到符合条件的在用笼位。",
        "summary": {
            "kind": "current_animals",
            "person": scope.person,
            "period": {"asOf": today.isoformat()},
            "groups": groups,
        },
        "results": details,
        "followUps": actions,
    }


def business_answer(actor, scope, today, *, database_path=None):
    with authorized_snapshot(actor, database_path=database_path) as (conn, check_deadline):
        clarification = _clarify_person(conn, check_deadline, scope)
        if clarification:
            return clarification
        if scope.kind == "feeding_fee":
            reply = build_fee_answer(
                conn,
                months=list(scope.months),
                person=scope.person,
                group=scope.group,
                iacuc=scope.iacuc,
                as_of=today,
                cutoff=scope.cutoff,
                check_deadline=check_deadline,
            )
            reply["answer"] = "饲养费按原始项目负责人组合展示产生额、单位支持和应缴。"
            reply["followUps"] = (
                [_option(f"只看 {month}", month=month) for month in scope.months[-4:]] if len(scope.months) > 1 else []
            )
        else:
            reply = _animals(conn, check_deadline, scope, today)
    reply["context"] = scope.payload()
    if summary := reply.get("summary"):
        if scope.iacuc:
            summary["iacuc"] = scope.iacuc
        groups = summary["groups"]
        if len(groups) > 1 and not scope.group:
            reply["followUps"].extend(_option(f"只看 {item['pi']}", group=item["pi"]) for item in groups[:4])
    if len(json.dumps(reply, ensure_ascii=False, allow_nan=False).encode()) > MAX_RESULT_BYTES:
        raise QueryLimitError("查询结果超过大小限制，请缩小月份或指定负责人组合")
    return reply
