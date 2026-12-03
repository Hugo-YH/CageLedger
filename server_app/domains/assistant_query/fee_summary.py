"""Answer a specific feeding-fee period using the same sources as settlement."""

from datetime import date

from server_app.domains.billing.charging import dates_in_month
from server_app.domains.iacuc import normalize_iacuc_number
from server_app.domains.intake.animal_species import animal_label, requested_species
from server_app.repositories.person_names import split_person_names

from .fee_species import frozen_species_issue, species_entries
from .feeding_fee import FEEDING_FEE_DATASET, MAX_GROUPS, SOURCE_ERRORS, _cents, _fee_sources, _keys, _months
from .model import QueryError, QueryLimitError

AMOUNTS = {"grossAmount": "amount", "supportAmount": "supportAmount", "payableAmount": "payableAmount"}
DETAIL_FIELDS = ("month", "pi", *AMOUNTS, "status", "source", "note")


def _evidence_through(lines, month, cutoff):
    dates = dates_in_month(month)
    by_date = {}
    for line in lines:
        day = line.get("date")
        if day not in dates or day in by_date:
            return None
        by_date[day] = line
    requested = dates[: cutoff.day]
    if any(day not in by_date for day in requested):
        return None
    return [by_date[day] for day in requested]


def _breakdown(lines):
    if not lines:
        return None
    result = []
    for line in lines:
        entries = line.get("iacucBreakdown")
        if not isinstance(entries, list) or any(not isinstance(entry, dict) for entry in entries):
            return None
        if not entries:
            counts = (line.get("animalCount"), line.get("cageCount"))
            known = [value for value in counts if value is not None]
            if (
                line.get("amount") != 0
                or not known
                or any(type(value) not in (int, float) or value != 0 for value in known)
            ):
                return None
        result.extend(entries)
    return result


def _project_membership(evidence, code):
    if evidence.sheets is not None:
        return any(normalize_iacuc_number(sheet.get("iacuc", "")) == code for sheet in evidence.sheets)
    declared = (evidence.statement or {}).get("iacucs")
    if isinstance(declared, list) and declared:
        projects = [normalize_iacuc_number(value) for value in declared]
        if all(projects):
            return code in projects
    return None


def _target(evidence):
    if evidence.source == "live" and evidence.sheets:
        return {"view": "billing-quantity-saved"}
    workflow_id = evidence.statement.get("workflowId") if isinstance(evidence.statement, dict) else None
    if isinstance(workflow_id, str) and workflow_id:
        return {"view": "workflow-center", "workflowId": workflow_id}
    return None


def _row(key, status, *, evidence=None, amounts=None, note=None):
    target = _target(evidence) if evidence is not None else None
    return {
        "month": key[0],
        "pi": key[1],
        **(amounts if amounts is not None else dict.fromkeys(AMOUNTS)),
        "source": evidence.source if evidence is not None else None,
        "status": status,
        **({"note": note} if note else {}),
        **({"target": target} if target is not None else {}),
    }


def _payable(evidence, lines, *, cutoff):
    if cutoff is None and evidence.statement is not None:
        return _cents([evidence.statement.get("totalAmount")]), None
    cumulative = _cents([lines[-1].get("cumulative")]) if lines else None
    if cutoff is None:
        return cumulative, None
    daily = _cents(line.get("amount") for line in lines)
    if cumulative is not None and daily is not None and cumulative != daily:
        return None, "截至日的逐日应缴金额与累计金额不一致。"
    return daily if daily is not None else cumulative, None


def _project_breakdown(breakdown, project):
    if breakdown is None:
        return None
    selected = []
    for entry in breakdown:
        code = normalize_iacuc_number(entry.get("iacuc", ""))
        if not code:
            return None
        if code == project:
            selected.append(entry)
    return selected


def _evidence_row(key, evidence, cutoff, project, species):
    lines = evidence.lines
    if lines is None:
        return _row(key, "error", evidence=evidence, note="来源记录需核查。")
    membership = _project_membership(evidence, project) if project else None
    if membership is False and evidence.sheets is not None:
        return _row(key, "no_record")
    if cutoff:
        lines = _evidence_through(lines, key[0], cutoff)
        if lines is None:
            if membership is False:
                return _row(key, "no_record")
            return _row(key, "partial", evidence=evidence, note="来源缺少截至日期的完整逐日明细。")
    breakdown = _breakdown(lines)
    selected = breakdown
    if project:
        selected = _project_breakdown(breakdown, project)
        if selected is None:
            if membership is False:
                return _row(key, "no_record")
            return _row(key, "partial", evidence=evidence, note="来源未保存可核对的项目费用明细。")
        if selected and membership is False:
            return _row(key, "partial", evidence=evidence, note="冻结账单的项目范围与明细不一致。")
        if not selected and membership is not True and (not species or membership is False):
            return _row(key, "no_record")
    if species and breakdown is None:
        return _row(key, "partial", evidence=evidence, note="账单缺少可按物种拆分的饲养费明细。")
    if (project or species) and evidence.source == "frozen":
        if species and (issue := frozen_species_issue(evidence.statement, lines, key[0], cutoff)):
            return _row(key, "partial", evidence=evidence, note=issue)
        expected, note = _payable(evidence, lines, cutoff=cutoff)
        allocated_payable = _cents(entry.get("payableAmount") for entry in breakdown)
        if species and (expected is None or allocated_payable is None):
            return _row(key, "partial", evidence=evidence, note="冻结账单缺少可核对的应缴金额，物种费用待核对。")
        if note or (expected is not None and allocated_payable is not None and expected != allocated_payable):
            return _row(key, "partial", evidence=evidence, note=note or "冻结账单的应缴金额与逐项拆分不一致。")
    if species:
        selected = species_entries(selected, species, evidence.rooms)
        if selected is None:
            return _row(
                key, "partial", evidence=evidence, note="账单明细的物种缺失或与计费项目不一致，物种费用待核对。"
            )
        if not selected:
            return _row(key, "no_record")
    amounts = {
        key: _cents(entry.get(field) for entry in selected) if selected is not None else None
        for key, field in AMOUNTS.items()
    }
    note = None
    if not project and not species:
        amounts["payableAmount"], note = _payable(evidence, lines, cutoff=cutoff)
    gross, support, payable = (amounts[field] for field in AMOUNTS)
    if None not in (gross, support, payable) and gross - support != payable:
        amounts["grossAmount"] = amounts["supportAmount"] = None
        note = "来源的产生额、支持额与应缴额无法核对。"
    status = "partial" if None in amounts.values() else "ready"
    if status == "partial" and note is None:
        note = "来源缺少可核对的部分金额。"
    return _row(key, status, evidence=evidence, amounts=amounts, note=note)


def _yuan(cents):
    return cents / 100 if cents is not None else None


def _amount_summary(rows, field):
    amounts = [row[field] for row in rows if row[field] is not None]
    subtotal = _yuan(sum(amounts)) if amounts else None
    return {
        "knownSubtotal": subtotal,
        "completeTotal": subtotal if len(amounts) == len(rows) else None,
        "knownMonths": len(amounts),
    }


def _group(pi, rows):
    return {
        "pi": pi,
        "coverage": {
            "requestedMonths": len(rows),
            "recordedMonths": sum(row["status"] != "no_record" for row in rows),
            "frozenMonths": sum(row["source"] == "frozen" for row in rows),
            "liveMonths": sum(row["source"] == "live" for row in rows),
            "noRecordMonths": sum(row["status"] == "no_record" for row in rows),
            "errorMonths": sum(row["status"] == "error" for row in rows),
        },
        "amounts": {field: _amount_summary(rows, field) for field in AMOUNTS},
        "rows": [{**row, **{field: _yuan(row[field]) for field in AMOUNTS}} for row in rows],
    }


def fee_headline(summary, scope, period):
    groups = summary["groups"]
    subject = f"IACUC {scope.iacuc}" if scope.iacuc else scope.person
    if not groups:
        return f"{subject}在 {period} 没有可核实的饲养费记录。"
    fields = [scope.fee_metric] if scope.fee_metric else list(AMOUNTS)
    labels = {"grossAmount": "产生", "supportAmount": "单位支持", "payableAmount": "应缴"}
    lines = []
    for group in groups[:3]:
        parts = []
        for field in fields:
            amount = group["amounts"][field]
            value = amount["knownSubtotal"]
            if value is None:
                parts.append(f"{labels[field]}金额待核实")
            else:
                qualifier = "已核实小计 " if amount["completeTotal"] is None else ""
                parts.append(f"{labels[field]}{qualifier}{value:,.2f} 元")
        lines.append(f"{group['pi'] or '未登记负责人组合'}{'，'.join(parts)}")
    remaining = f"。共 {len(groups)} 个负责人组合，完整明细见下方" if len(groups) > 3 else ""
    prefix = f"{subject}，" if scope.iacuc else ""
    return f"{prefix}{period} 饲养费，{'。'.join(lines)}{remaining}。"


def _result(rows):
    fields = FEEDING_FEE_DATASET.fields
    return {
        "dataset": "feeding_fee_monthly",
        "label": FEEDING_FEE_DATASET.label,
        "grain": FEEDING_FEE_DATASET.grain,
        "columns": [
            {"key": key, "label": fields[key].label, "type": fields[key].kind}
            if key in fields
            else {"key": key, "label": "核算说明", "type": "text"}
            for key in DETAIL_FIELDS
        ],
        "rows": [{key: row.get(key) for key in DETAIL_FIELDS} for row in rows],
        "targets": [row.get("target") for row in rows],
        "nextOffset": None,
    }


def build_fee_answer(
    conn,
    *,
    months: list[str],
    person: str,
    group: str | None,
    as_of: date,
    cutoff: date | None,
    check_deadline,
    iacuc: str | None = None,
    person_role: str | None = None,
    species: str | None = None,
):
    months = _months([{"field": "month", "op": "in", "value": months}])
    person = person.strip()
    if not months or not person:
        raise QueryError("请指明饲养费查询月份和负责人")
    owner = person_role == "owner"
    if group is not None and not owner and person not in split_person_names(group):
        raise QueryError("负责人不在指定的原始组合中")
    cutoff_month = cutoff.isoformat()[:7] if cutoff is not None else None
    if cutoff is not None and (cutoff > as_of or cutoff_month not in months):
        raise QueryError("截至日期须在查询月份内，且不晚于查询日期")
    project = normalize_iacuc_number(iacuc) if iacuc is not None else None
    if iacuc is not None and not project:
        raise QueryError("请提供有效的 IACUC 编号")
    if owner and not project:
        raise QueryError("按实验负责人查饲养费时，请先指定关联的 IACUC")
    if species is not None:
        species = requested_species(species)
        if not species:
            raise QueryError("请选择有效的饲养费物种")
    keys = _keys(
        conn,
        months,
        {group} if group is not None else None,
        [] if owner else [person],
        check_deadline,
        project=project if owner else None,
    )
    data = {}
    for key, evidence in _fee_sources(conn, keys, check_deadline):
        try:
            row = _evidence_row(key, evidence, cutoff if key[0] == cutoff_month else None, project, species)
        except SOURCE_ERRORS:
            row = _row(key, "error", evidence=evidence, note="来源记录需核查。")
        if row["status"] != "no_record":
            data[key] = row
    groups = [group] if group is not None else sorted({pi for _, pi in data})
    if len(groups) * len(months) > MAX_GROUPS:
        raise QueryLimitError("饲养费明细超过范围，请缩小月份或指定负责人组合")
    summaries = [
        _group(pi, [data.get((month, pi)) or _row((month, pi), "no_record") for month in months]) for pi in groups
    ]
    rows = [row for summary in summaries for row in summary["rows"]]
    return {
        "summary": {
            "kind": "feeding_fee",
            "period": {"months": months, "asOf": as_of.isoformat(), "cutoff": cutoff.isoformat() if cutoff else None},
            "person": person,
            **({"iacuc": project} if project else {}),
            **({"species": animal_label(species)} if species else {}),
            **(
                {"notes": ["实验负责人用于定位关联项目，以下金额为该 IACUC 按原始项目负责人组合核算的费用。"]}
                if owner
                else {}
            ),
            "groups": summaries,
        },
        "results": [_result(rows)],
    }
