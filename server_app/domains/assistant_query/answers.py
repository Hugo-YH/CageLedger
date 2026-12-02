"""Read and present the supported business metrics within one authorized snapshot."""

import json
from dataclasses import replace

from server_app.domains.iacuc.rules import is_valid_iacuc_number
from server_app.domains.intake.animal_species import animal_label

from .animal_ledger import build_ledger_answer, has_ledger_records
from .fee_summary import build_fee_answer
from .feeding_fee import _keys, fee_owner_projects
from .intent import PERSON_ROLES
from .model import QueryLimitError
from .query import MAX_RESULT_BYTES, Query, authorized_snapshot

ANIMAL_METRICS = [
    {"op": "sum", "field": "animalCount", "as": "recordedAnimals"},
    {"op": "countDistinct", "field": "slotId", "as": "activeCages"},
    {"op": "countMissing", "field": "animalCount", "as": "missingCages"},
]
SOURCE_LABELS = {"cage_map": "按笼位图", "quantity_sheets": "按数量统计表"}


def _condition(field, op, value):
    return {"field": field, "op": op, "value": value}


def _people(scope):
    result = [_condition(scope.person_role or "pi", "person", scope.person)]
    if scope.group:
        result.append(_condition("pi", "eq", scope.group))
    return result


def _animal_filters(scope):
    filters = [_condition("status", "eq", "active"), *_people(scope)]
    if scope.iacuc:
        filters.append(_condition("iacuc", "eq", scope.iacuc))
    if scope.species:
        filters.append(_condition("speciesCode", "eq", scope.species))
    return filters


def _run(conn, check_deadline, request):
    return Query(request).execute(conn, check_deadline, {})


def _option(label, **action):
    return {"label": label, "action": action}


def _source_options(exclude=None):
    return [_option(label, source=source) for source, label in SOURCE_LABELS.items() if source != exclude]


def _clarify_source(scope):
    title = "按哪个来源统计动物数量？"
    return {
        "answer": title,
        "clarification": {
            "title": title,
            "description": "笼位图统计当前在用笼位的登记只数。数量统计表查看最近保存月份的台账结余。",
        },
        "results": [],
        "context": scope.payload(),
        "followUps": _source_options(),
    }


def _role_matches(conn, check_deadline, scope, today):
    if scope.kind == "feeding_fee":
        pi = _keys(
            conn,
            scope.months,
            {scope.group} if scope.group else None,
            [scope.person],
            check_deadline,
            project=scope.iacuc,
        )
        owner, _ = fee_owner_projects(conn, scope.months, scope.person, scope.group, scope.iacuc, check_deadline)
        return [role for role, found in (("pi", pi), ("owner", owner)) if found]
    matches = []
    for role in PERSON_ROLES:
        candidate = replace(scope, person_role=role)
        if scope.source == "quantity_sheets":
            if has_ledger_records(conn, candidate, today, check_deadline):
                matches.append(role)
        elif _run(
            conn,
            check_deadline,
            {"dataset": "occupancies", "filters": _animal_filters(candidate), "select": ["id"], "limit": 1},
        )["rows"]:
            matches.append(role)
    return matches


def _clarify_role(scope, roles):
    title = "按哪个负责人角色查询？"
    return {
        "answer": title,
        "clarification": {
            "title": title,
            "description": f"「{scope.person}」同时匹配项目负责人和实验负责人字段，请选择查询口径。",
        },
        "results": [],
        "context": scope.payload(),
        "followUps": [_option(f"按{PERSON_ROLES[role]}查询", personRole=role) for role in roles],
    }


def _clarify_owner_fee(conn, check_deadline, scope):
    if scope.iacuc:
        matched, _ = fee_owner_projects(conn, scope.months, scope.person, scope.group, scope.iacuc, check_deadline)
        if matched:
            return None
    _, projects = fee_owner_projects(conn, scope.months, scope.person, scope.group, None, check_deadline)
    title = "请选择要核对饲养费的 IACUC" if projects else "请提供可核对的关联 IACUC"
    description = "饲养费按项目负责人组合结算。按实验负责人查询时，可以选择关联 IACUC，查看该项目的饲养费。"
    if scope.iacuc:
        description = "未找到该实验负责人与所选 IACUC 的关联记录。" + description
    return {
        "answer": title,
        "clarification": {"title": title, "description": description},
        "results": [],
        "context": scope.payload(),
        "followUps": [_option(f"只查 {project}", iacuc=project) for project in projects],
    }


def _clarify_person(conn, check_deadline, scope):
    rows = conn.execute("SELECT 1 FROM researchers WHERE name = ? LIMIT 2", (scope.person,)).fetchall()
    if len(rows) < 2 or scope.iacuc:
        return None
    dataset = "iacuc_projects"
    filters = _people(scope)
    if scope.kind == "current_animals":
        dataset = "quantity_sheets" if scope.source == "quantity_sheets" else "occupancies"
        if dataset == "occupancies":
            filters = _animal_filters(scope)
    projects = _run(
        conn,
        check_deadline,
        {
            "dataset": dataset,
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
    for row in groups:
        row["pi"] = row["pi"] or ""
    actions = [_option("按饲养间查看", detail="room")] if groups and scope.detail != "room" else []
    if scope.detail != "missing" and any(row["missingCages"] for row in groups):
        actions.append(_option("查看未填数量的笼位", detail="missing"))
    details = [_animal_details(conn, check_deadline, filters, scope.detail)] if groups and scope.detail else []
    if groups:
        details.append(result)
    notes = []
    if scope.person_role == "owner":
        notes.append("按笼位登记的实验负责人筛选，结果保留项目负责人组合。")
    if scope.species:
        unknown = _run(
            conn,
            check_deadline,
            {
                "dataset": "occupancies",
                "filters": [*_animal_filters(replace(scope, species=None)), {"field": "speciesCode", "op": "isNull"}],
                "metrics": [{"op": "countDistinct", "field": "slotId", "as": "unknownCages"}],
            },
        )["rows"][0]["unknownCages"]
        if unknown:
            notes.append(f"该范围还有 {unknown} 个在用笼位的物种未能确认，未纳入统计。")
    return {
        "answer": "当前在养按在用笼位的登记只数统计。" if groups else "没有查到符合条件的在用笼位。",
        "summary": {
            "kind": "current_animals",
            "person": scope.person,
            "source": "cage_map",
            "period": {"asOf": today.isoformat()},
            "groups": groups,
            **({"notes": notes} if notes else {}),
        },
        "results": details,
        "followUps": actions,
    }


def business_answer(actor, scope, today, *, database_path=None, progress=None):
    with authorized_snapshot(actor, database_path=database_path) as (conn, check_deadline):
        if scope.kind == "current_animals" and scope.source is None:
            if progress:
                progress("resolve_source", f"确认{scope.person}的动物数量来源")
            return _clarify_source(scope)
        if progress:
            progress("resolve_person", f"核对{scope.person}的负责人角色和查询范围")
        if not scope.person_role:
            roles = _role_matches(conn, check_deadline, scope, today)
            if len(roles) > 1:
                return _clarify_role(scope, roles)
            if roles:
                scope = replace(scope, person_role=roles[0])
        if scope.kind == "feeding_fee" and scope.person_role == "owner":
            clarification = _clarify_owner_fee(conn, check_deadline, scope)
            if clarification:
                return clarification
        clarification = _clarify_person(conn, check_deadline, scope)
        if clarification:
            return clarification
        subject = PERSON_ROLES.get(scope.person_role, "") + scope.person
        if scope.kind == "feeding_fee":
            period = (
                "、".join(scope.months)
                if len(scope.months) <= 3
                else f"{scope.months[0]} 至 {scope.months[-1]}（{len(scope.months)} 个月）"
            )
            billing_subject = f"IACUC {scope.iacuc}" if scope.iacuc else subject
            if progress:
                progress("read_billing", f"读取{billing_subject} {period} 的饲养费记录")
            reply = build_fee_answer(
                conn,
                months=list(scope.months),
                person=scope.person,
                group=scope.group,
                iacuc=scope.iacuc,
                person_role=scope.person_role,
                as_of=today,
                cutoff=scope.cutoff,
                check_deadline=check_deadline,
            )
            reply["answer"] = (
                "以下是该 IACUC 在各原始项目负责人组合下的饲养费。"
                if scope.person_role == "owner"
                else "饲养费按原始项目负责人组合展示产生额、单位支持和应缴。"
            )
            reply["followUps"] = (
                [_option(f"只看 {month}", month=month) for month in scope.months[-4:]] if len(scope.months) > 1 else []
            )
        elif scope.source == "quantity_sheets":
            if progress:
                progress("read_quantity_sheets", f"读取{subject}最近保存的数量统计表")
            reply = build_ledger_answer(conn, scope, today, check_deadline)
            reply["answer"] = (
                "按最近保存月份的数量统计表读取已登记动物结余。"
                if reply["summary"]["groups"]
                else "没有找到符合该范围的数量统计表。"
            )
        else:
            if progress:
                progress("read_cage_map", f"读取{subject}的在用笼位记录")
            reply = _animals(conn, check_deadline, scope, today)
    if progress:
        if scope.kind == "feeding_fee":
            progress("summarize", f"整理{billing_subject} {period} 的饲养费结果")
        else:
            progress("summarize", f"整理{subject}的数量统计结果")
    reply["context"] = scope.payload()
    if scope.kind == "current_animals":
        reply.setdefault("followUps", []).extend(_source_options(scope.source))
    if summary := reply.get("summary"):
        if scope.person_role:
            summary["personRole"] = scope.person_role
        if scope.iacuc:
            summary["iacuc"] = scope.iacuc
        if scope.species:
            summary["species"] = animal_label(scope.species)
        groups = summary["groups"]
        if len(groups) > 1 and not scope.group:
            reply["followUps"].extend(
                _option(f"只看 {item['pi']}", group=item["pi"]) for item in groups[:4] if item["pi"]
            )
    if len(json.dumps(reply, ensure_ascii=False, allow_nan=False).encode()) > MAX_RESULT_BYTES:
        raise QueryLimitError("查询结果超过大小限制，请缩小月份或指定负责人组合")
    return reply
