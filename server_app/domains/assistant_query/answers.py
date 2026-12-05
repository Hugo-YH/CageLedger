"""Read and present the supported business metrics within one authorized snapshot."""

import json
from dataclasses import replace

from server_app.config import ASSISTANT_SMART_QUERY
from server_app.domains.iacuc.rules import is_valid_iacuc_number
from server_app.domains.intake.animal_species import animal_label

from .animal_ledger import build_ledger_answer, has_ledger_records
from .animal_sources import ledger_totals, parallel_headcount
from .fee_summary import build_fee_answer, fee_headline
from .feeding_fee import _keys, fee_owner_projects
from .intent import PERSON_ROLES
from .model import QueryLimitError
from .query import DATASETS, MAX_RESULT_BYTES, Query, authorized_snapshot, execute_pageable, record_result
from .read_catalog import visible_catalog

ANIMAL_METRICS = [
    {"op": "sum", "field": "animalCount", "as": "recordedAnimals"},
    {"op": "countDistinct", "field": "slotId", "as": "activeCages"},
    {"op": "countMissing", "field": "animalCount", "as": "missingCages"},
]
SOURCE_LABELS = {"cage_map": "按笼位图", "quantity_sheets": "按数量统计表"}


def _condition(field, op, value):
    return {"field": field, "op": op, "value": value}


def _people(scope):
    result = [_condition(scope.person_role or "pi", "person", scope.person)] if scope.person else []
    if scope.group:
        result.append(_condition("pi", "eq", scope.group))
    return result


def _animal_filters(scope):
    filters = [_condition("status", "eq", "active"), *_people(scope)]
    if scope.room_id:
        filters.append(_condition("roomId", "eq", scope.room_id))
    if scope.iacuc:
        filters.append(_condition("iacuc", "eq", scope.iacuc))
    if scope.species:
        filters.append(_condition("speciesCode", "eq", scope.species))
    return filters


def _option(label, **action):
    return {"label": label, "action": action}


def clarify_scope(scope, title, description=None, *, field=None, options=()):
    return {
        "answer": title,
        "clarification": {
            "title": title,
            **({"description": description} if description else {}),
            **({"field": field} if field else {}),
            **({"options": options} if options else {}),
        },
        "results": [],
        **({"context": scope.payload()} if scope else {}),
    }


def _clarify_source(scope, ledger_date, *, only_cages):
    cages = scope.count_metric == "cages" or only_cages
    title = "按哪个来源统计笼数？" if cages else "按哪个来源统计动物数量？"
    if only_cages and scope.count_metric != "cages":
        title = "动物只数待核对，要查看哪个来源的笼数？"
    cage_map = "每个在用笼位计一笼。" if cages else "按当前在用笼位的登记只数统计。"
    ledger = "按表内登记的笼数和只数结余统计。"
    ledger += f"最近登记于 {ledger_date}。" if ledger_date else "登记结余仍待核对。"
    return {
        "answer": title,
        "textFormat": "markdown",
        "clarification": {
            "title": title,
            "description": f"- **笼位图**　{cage_map}\n- **数量统计表**　{ledger}",
        },
        "results": [],
        "context": scope.payload(),
        "followUps": [_option(label, source=source) for source, label in SOURCE_LABELS.items()],
    }


def _resolve_animal_source(scope, cages_for, ledger_for, *, smart, room_label):
    found, animal_sources, cage_sources = set(), set(), set()
    ledger_date = None
    matching_roles = []
    for role in (scope.person_role,) if scope.person_role or not scope.person else PERSON_ROLES:
        candidate = replace(scope, person_role=role)
        cages = cages_for(candidate)
        if cages["activeCages"]:
            found.add("cage_map")
            cage_sources.add("cage_map")
            if cages["recordedAnimals"] is not None:
                animal_sources.add("cage_map")
        ledger = ledger_for(candidate)["summary"]
        if ledger["groups"]:
            found.add("quantity_sheets")
            if any(group["recordedAnimals"] is not None for group in ledger["groups"]):
                animal_sources.add("quantity_sheets")
            if any(group["recordedCages"] is not None for group in ledger["groups"]):
                cage_sources.add("quantity_sheets")
            ledger_date = max(ledger_date or "", ledger["period"].get("recordedThrough") or "")
        if role and (cages["activeCages"] or ledger["groups"]):
            matching_roles.append(role)
    if smart and not scope.person_role and matching_roles:
        if len(matching_roles) > 1:
            return scope, _clarify_role(scope, matching_roles)
        scope = replace(scope, person_role=matching_roles[0])
    choices = (cage_sources if scope.count_metric == "cages" else animal_sources) or cage_sources or found
    if smart and scope.compare_sources and found:
        return scope, None
    if len(choices) == 1:
        return replace(scope, source=next(iter(choices))), None
    if choices:
        if smart:
            return scope, None  # Both readings can be presented in the same authorized snapshot.
        return scope, _clarify_source(scope, ledger_date, only_cages=not animal_sources and bool(cage_sources))
    subject = " · ".join(
        filter(
            None,
            (
                PERSON_ROLES.get(scope.person_role),
                scope.group or scope.person or room_label,
                animal_label(scope.species) if scope.species else None,
                scope.iacuc,
            ),
        )
    )
    return scope, {
        "answer": f"在当前可查范围内，笼位图和数量统计表都没有符合「{subject}」的记录。",
        "context": scope.payload(),
        "results": [],
    }


def _role_matches(conn, check_deadline, scope, today, run, *, restricted):
    if scope.kind == "feeding_fee":
        pi = _keys(
            conn,
            scope.months,
            {scope.group} if scope.group else None,
            [scope.person],
            check_deadline,
            project=scope.iacuc,
        )
        owner, _, _ = fee_owner_projects(conn, scope.months, scope.person, scope.group, scope.iacuc, check_deadline)
        return [role for role, found in (("pi", pi), ("owner", owner)) if found]
    matches = []
    for role in PERSON_ROLES:
        candidate = replace(scope, person_role=role)
        if scope.source == "quantity_sheets":
            if has_ledger_records(conn, candidate, today, check_deadline, restricted=restricted):
                matches.append(role)
        elif run(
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


def _owner_fee_scope(conn, check_deadline, scope, *, smart):
    if scope.iacuc:
        matched, _, _ = fee_owner_projects(conn, scope.months, scope.person, scope.group, scope.iacuc, check_deadline)
        if matched:
            return scope, None
    _, projects, unresolved = fee_owner_projects(conn, scope.months, scope.person, scope.group, None, check_deadline)
    if smart and not scope.iacuc and not unresolved and len(projects) == 1:
        return replace(scope, iacuc=projects[0]), None
    title = "请选择要核对饲养费的 IACUC" if projects else "请提供可核对的关联 IACUC"
    description = "饲养费按项目负责人组合结算。按实验负责人查询时，可以选择关联 IACUC，查看该项目的饲养费。"
    if scope.iacuc:
        description = "未找到该实验负责人与所选 IACUC 的关联记录。" + description
    return scope, {
        "answer": title,
        "clarification": {"title": title, "description": description},
        "results": [],
        "context": scope.payload(),
        "followUps": [_option(f"只查 {project}", iacuc=project) for project in projects],
    }


def _clarify_person(conn, scope, run):
    if not scope.person:
        return None
    rows = conn.execute("SELECT 1 FROM researchers WHERE name = ? LIMIT 2", (scope.person,)).fetchall()
    if len(rows) < 2 or scope.iacuc:
        return None
    datasets = ["iacuc_projects"]
    if scope.kind == "current_animals":
        datasets = {"quantity_sheets": ["quantity_sheets"], "cage_map": ["occupancies"]}.get(
            scope.source, ["occupancies", "quantity_sheets"]
        )
    projects = []
    for dataset in datasets:
        filters = _animal_filters(scope) if dataset == "occupancies" else _people(scope)
        if dataset == "quantity_sheets":
            if scope.ledger_period:
                filters.append(_condition("month", "eq", scope.ledger_period[:7]))
            if scope.room_id:
                filters.append(_condition("roomId", "eq", scope.room_id))
        result = run(
            {
                "dataset": dataset,
                "filters": [*filters, {"field": "iacuc", "op": "notNull"}],
                "groupBy": ["iacuc"],
                "limit": 8,
            }
        )
        for row in result["rows"]:
            project = row["iacuc"]
            if (
                isinstance(project, str)
                and len(project) <= 64
                and is_valid_iacuc_number(project)
                and project not in projects
            ):
                projects.append(project)
    text = f"实验人员目录中有多位「{scope.person}」。请先选择要查的 IACUC，或直接回复「只查」加编号。"
    return {
        "answer": text,
        "clarification": {"title": text},
        "results": [],
        "context": scope.payload(),
        "followUps": [_option(f"只查 {project}", iacuc=project) for project in projects[:8]],
    }


def _animal_details(run, filters, detail):
    if detail == "missing":
        return run(
            {
                "dataset": "occupancies",
                "filters": [*filters, {"field": "animalCount", "op": "isNull"}],
                "select": ["pi", "room.name", "rack.name", "slot.code", "iacuc"],
            },
            present=lambda result: {**result, "label": "未填写只数的在用笼位"},
        )
    return run(
        {
            "dataset": "occupancies",
            "filters": filters,
            "groupBy": ["pi", "roomId", "room.name"],
            "metrics": ANIMAL_METRICS,
        },
        present=_present_animal_rooms,
    )


def _present_animal_rooms(result):
    result["targets"] = [
        {"view": "cages", "roomId": row.pop("roomId")} if row.get("roomId") else None for row in result["rows"]
    ]
    result["columns"] = [column for column in result["columns"] if column["key"] != "roomId"]
    return {**result, "label": "按饲养间查看"}


def _registered_count(value, unit, missing, record_unit):
    if value is None:
        return f"{unit}数待核对"
    text = f"已登记 {value} {unit}"
    return f"{text}（另有 {missing} {record_unit}的{unit}数待核对）" if missing else text


def _animal_summary_text(scope, period, group, subject):
    if scope.source == "quantity_sheets":
        source = f"{period['month']} 数量统计表截至 {period['asOf']} 的登记结余"
        cages = _registered_count(group["recordedCages"], "笼", group["missingCageCount"], "张表")
        animals = _registered_count(group["recordedAnimals"], "只", group["missingCount"], "张表")
    else:
        source = f"{period['asOf']} 的笼位图"
        cages = f"占用 {group['activeCages']} 个笼位"
        animals = _registered_count(group["recordedAnimals"], "只", group["missingCages"], "个笼位")
    counts = (cages, animals) if scope.count_metric == "cages" or group["recordedAnimals"] is None else (animals, cages)
    return f"按 {source}，{subject}{counts[0]}，{counts[1]}。"


def _unclassified_cages(run, scope):
    return run(
        {
            "dataset": "occupancies",
            "filters": [*_animal_filters(replace(scope, species=None)), {"field": "speciesCode", "op": "isNull"}],
            "metrics": [{"op": "countDistinct", "field": "slotId", "as": "unknownCages"}],
        }
    )["rows"][0]["unknownCages"]


def _animals(run, scope, today):
    filters = _animal_filters(scope)
    result = run(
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
    details = [_animal_details(run, filters, scope.detail)] if groups and scope.detail else []
    if groups:
        details.append(result)
    notes = []
    if scope.person_role == "owner":
        notes.append("按笼位登记的实验负责人筛选，结果保留项目负责人组合。")
    if scope.species and (unknown := _unclassified_cages(run, scope)):
        notes.append(f"该范围还有 {unknown} 个在用笼位的物种未能确认，未纳入统计。")
    return {
        "answer": "按当前在用笼位统计笼数和已登记的动物只数。" if groups else "没有查到符合条件的在用笼位。",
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


def business_answer(
    actor,
    scope,
    today,
    *,
    database_path=None,
    progress=None,
    room_id=None,
    spoken_room_id=None,
    smart=ASSISTANT_SMART_QUERY,
):
    with authorized_snapshot(actor, database_path=database_path) as (conn, check_deadline, access):
        catalog = visible_catalog(DATASETS, access)
        if scope.kind == "feeding_fee" and "feeding_fee_monthly" not in catalog:
            raise PermissionError("当前账号需要结算汇总授权才能查询跨饲养间饲养费")
        if spoken_room_id and smart and scope.kind == "current_animals":
            scope = replace(scope, spoken_room_id=spoken_room_id)
        if room_id and scope.spoken_room_id and room_id != scope.spoken_room_id:
            return clarify_scope(scope, "当前页面的饲养间与上轮查询不同，请确认要查看哪个房间。")
        room_id = room_id or scope.spoken_room_id or scope.room_id
        room_label = ""
        if room_id:
            if scope.kind == "feeding_fee":
                return clarify_scope(scope, "饲养费按项目负责人组合核算，请移除当前饲养间范围后查询。")
            rooms = Query(
                {"dataset": "rooms", "select": ["name"], "filters": [_condition("id", "eq", room_id)]}, catalog
            ).execute(conn, check_deadline, {})["rows"]
            if not rooms:
                raise PermissionError("该饲养间不在当前可查范围，请重新选择。")
            room_label = rooms[0]["name"]
            scope = replace(scope, room_id=room_id)
        ledgers = {}
        totals = {}

        def ledger_for(candidate):
            role = candidate.person_role or "pi"
            if role not in ledgers:
                ledgers[role] = build_ledger_answer(
                    conn, candidate, today, check_deadline, restricted=access.restricted
                )
            return ledgers[role]

        def run(request, *, present=None):
            query = Query(request, catalog)
            if present is not None:
                return execute_pageable(query, conn, check_deadline, {}, access, present=present)
            return query.execute(conn, check_deadline, {})

        def cages_for(candidate):
            role = candidate.person_role
            if role not in totals:
                totals[role] = run(
                    {"dataset": "occupancies", "filters": _animal_filters(candidate), "metrics": ANIMAL_METRICS}
                )["rows"][0]
            return totals[role]

        def reference_sheets(reply):
            for result in reply["results"]:
                record_result(
                    result,
                    [(target["sheetId"],) for target in result["targets"]],
                    access,
                    balance_period=reply["summary"]["period"],
                )
            return reply

        if not scope.person and not (smart and room_id and scope.kind == "current_animals"):
            return clarify_scope(scope, "请提供要查询的负责人姓名。")
        if scope.kind == "feeding_fee" and not scope.months:
            return clarify_scope(scope, "请告诉我要查哪些月份，例如「过去三个月」或「本月至今」。")
        if scope.ledger_period and len(scope.ledger_period) == 7:
            return clarify_scope(
                scope,
                f"要查 {scope.ledger_period} 的哪一天？",
                f"已经记下「{scope.person}」和原查询条件。可以直接回复日期，例如「15日」。",
            )
        if scope.kind == "current_animals" and scope.source is None:
            if progress:
                subject_metric = "笼数" if scope.count_metric == "cages" else "动物数量"
                progress("resolve_source", f"确认{scope.person}的{subject_metric}来源")
            scope, choice = _resolve_animal_source(scope, cages_for, ledger_for, smart=smart, room_label=room_label)
            if choice:
                return choice
        if progress:
            progress("resolve_person", f"核对{scope.person}的负责人角色和查询范围")
        if scope.person and not scope.person_role:
            roles = _role_matches(conn, check_deadline, scope, today, run, restricted=access.restricted)
            if len(roles) > 1:
                return _clarify_role(scope, roles)
            if roles:
                scope = replace(scope, person_role=roles[0])
        clarification = _clarify_person(conn, scope, run)
        if clarification:
            return clarification
        if scope.kind == "feeding_fee" and scope.person_role == "owner":
            scope, clarification = _owner_fee_scope(conn, check_deadline, scope, smart=smart)
            if clarification:
                return clarification
        subject = PERSON_ROLES.get(scope.person_role, "") + scope.person if scope.person else room_label
        if scope.kind == "feeding_fee":
            period = (
                "、".join(scope.months)
                if len(scope.months) <= 3
                else f"{scope.months[0]} 至 {scope.months[-1]}（{len(scope.months)} 个月）"
            )
            billing_subject = f"IACUC {scope.iacuc}" if scope.iacuc else subject
            if progress:
                species = animal_label(scope.species) if scope.species else ""
                progress("read_billing", f"读取{billing_subject} {period} 的{species}饲养费记录")
            reply = build_fee_answer(
                conn,
                months=list(scope.months),
                person=scope.person,
                group=scope.group,
                iacuc=scope.iacuc,
                person_role=scope.person_role,
                species=scope.species,
                as_of=today,
                cutoff=scope.cutoff,
                check_deadline=check_deadline,
            )
            if scope.fee_metric:
                reply["summary"]["feeMetric"] = scope.fee_metric
            reply["answer"] = (
                "以下是该 IACUC 在各原始项目负责人组合下的饲养费。"
                if scope.person_role == "owner"
                else "饲养费按原始项目负责人组合展示产生额、单位支持和应缴。"
            )
            if smart:
                reply["answer"] = fee_headline(reply["summary"], scope, period)
            reply["followUps"] = (
                [_option(f"只看 {month}", month=month) for month in scope.months[-4:]] if len(scope.months) > 1 else []
            )
        elif scope.source == "quantity_sheets":
            if progress:
                period = f" {scope.ledger_period} 的" if scope.ledger_period else "最近保存的"
                progress("read_quantity_sheets", f"读取{subject}{period}数量统计表")
            reply = reference_sheets(ledger_for(scope))
            if not reply["summary"]["groups"]:
                reply["answer"] = "没有找到符合该范围的数量统计表。"
            elif scope.ledger_period:
                reply["answer"] = f"按数量统计表核对截至 {scope.ledger_period} 的笼数和只数结余。"
            else:
                reply["answer"] = "按最近保存月份的数量统计表汇总已登记的笼数和只数。"
        elif scope.source is None:
            if progress:
                progress("read_cage_map", f"核对{subject}的笼位图和数量统计表")
            missing_species = _unclassified_cages(run, scope) if scope.species else 0
            reply = parallel_headcount(
                scope,
                subject,
                today,
                cages_for(scope),
                _animal_details(run, _animal_filters(scope), "room"),
                reference_sheets(ledger_for(scope)),
                missing_species,
            )
            if room_label:
                reply["evidence"]["scopeLabels"] = [f"饲养间 {room_label}"]
        else:
            if progress:
                progress("read_cage_map", f"读取{subject}的在用笼位记录")
            reply = _animals(run, scope, today)
        if access.restricted and scope.kind == "current_animals" and "summary" in reply:
            reply["summary"].setdefault("notes", []).append("本次按当前账号获授权的饲养间统计。")
        if (
            smart
            and scope.kind == "current_animals"
            and (groups := reply.get("summary", {}).get("groups"))
            and len(groups) > 1
        ):
            total = ledger_totals(groups) if scope.source == "quantity_sheets" else cages_for(scope)
            reply["answer"] = _animal_summary_text(scope, reply["summary"]["period"], total, scope.person or room_label)
        if scope.kind == "current_animals" and scope.source and not scope.ledger_period:
            alternative = "quantity_sheets" if scope.source == "cage_map" else "cage_map"
            has_alternative = (
                has_ledger_records(conn, scope, today, check_deadline, restricted=access.restricted)
                if alternative == "quantity_sheets"
                else bool(
                    run({"dataset": "occupancies", "filters": _animal_filters(scope), "select": ["id"], "limit": 1})[
                        "rows"
                    ]
                )
            )
            if has_alternative:
                reply.setdefault("followUps", []).append(_option(SOURCE_LABELS[alternative], source=alternative))
    if progress:
        if scope.kind == "feeding_fee":
            progress("summarize", f"整理{billing_subject} {period} 的饲养费结果")
        else:
            progress("summarize", f"整理{subject}的数量统计结果")
    reply["context"] = scope.payload()
    reply.setdefault("followUps", [])
    if summary := reply.get("summary"):
        if not scope.person and room_label:
            summary["person"] = room_label
        if scope.count_metric:
            summary["countMetric"] = scope.count_metric
        if scope.person_role:
            summary["personRole"] = scope.person_role
        if scope.iacuc:
            summary["iacuc"] = scope.iacuc
        if scope.species:
            summary["species"] = animal_label(scope.species)
        groups = summary["groups"]
        if scope.kind == "current_animals" and len(groups) == 1:
            reply["answer"] = _animal_summary_text(scope, summary["period"], groups[0], scope.person or room_label)
        if len(groups) > 1 and scope.person and not scope.group:
            reply["followUps"].extend(
                _option(f"只看 {item['pi']}", group=item["pi"]) for item in groups[:4] if item["pi"]
            )
    if len(json.dumps(reply, ensure_ascii=False, allow_nan=False).encode()) > MAX_RESULT_BYTES:
        raise QueryLimitError("查询结果超过大小限制，请缩小月份或指定负责人组合")
    return reply


def legacy_answer(results):
    for result in results:
        rows = result["rows"]
        if len(rows) != 1 or result["nextOffset"] is not None:
            continue
        if (
            result["dataset"] == "occupancies"
            and all(type(rows[0].get(key)) in (int, float) for key in ("activeCages", "missingCages"))
            and (rows[0].get("recordedAnimals") is None or type(rows[0]["recordedAnimals"]) in (int, float))
        ):
            row = rows[0]
            if not row["activeCages"]:
                return "没有查到符合条件的在用笼位。"
            if row.get("recordedAnimals") is None:
                return f"查到 {row['activeCages']} 个在用笼位，动物只数尚未登记。"
            summary = f"系统登记 {row['recordedAnimals']} 只动物，分布在 {row['activeCages']} 个在用笼位。"
            if row.get("pi"):
                summary = f"负责人 {row['pi']}。{summary}"
            return summary + (f"其中 {row['missingCages']} 个笼位未填只数。" if row["missingCages"] else "")
        if (
            result["dataset"] == "feeding_fee_monthly"
            and {"grossTotal", "supportTotal", "payableTotal"} <= rows[0].keys()
        ):
            row = rows[0]
            if all(type(row[key]) in (int, float) for key in ("grossTotal", "supportTotal", "payableTotal")):
                return (
                    f"产生饲养费 ¥{row['grossTotal']:,.2f}，"
                    f"单位支持 ¥{row['supportTotal']:,.2f}，应缴 ¥{row['payableTotal']:,.2f}。"
                )
            return "金额有缺项，请查看逐月状态和账单来源。"
    if not any(result["rows"] for result in results):
        return "没有查到符合条件的记录。"
    return "查询结果如下。"
