"""Read dated animal and cage balances saved in quantity sheets."""

import json
from collections import Counter, defaultdict
from datetime import date
from itertools import groupby

from server_app.domains.billing.profiles import BILLING_RULES
from server_app.domains.iacuc.rules import normalize_iacuc_number
from server_app.domains.intake.animal_species import animal_label, canonical_species
from server_app.repositories.person_names import split_person_names

from .model import QueryLimitError

MAX_MONTH_SHEETS = 200
SOURCE_TARGET = {"view": "billing-quantity-saved"}
DETAIL_COLUMNS = (
    ("recordedCages", "登记结余笼数", "integer"),
    ("recordedAnimals", "登记结余只数", "integer"),
    ("iacuc", "IACUC 编号", "text"),
    ("room", "饲养间", "text"),
    ("balanceDate", "登记日期", "date"),
    ("pi", "项目负责人组合", "people"),
    ("note", "记录说明", "text"),
)


def _payload(value):
    try:
        item = json.loads(value)
    except (TypeError, ValueError, RecursionError):
        return {}
    return item if isinstance(item, dict) else {}


def _species(sheet, room):
    explicit = sheet.get("species")
    if explicit not in (None, ""):
        return canonical_species(explicit)
    default = canonical_species(room.get("defaultSpecies"))
    item = room.get("defaultBillingItem")
    billing = BILLING_RULES.get(item, {}).get("species") if isinstance(item, str) else None
    if default and billing and default != billing:
        return None
    return default or billing


def _matching_sheets(conn, scope, today, check_deadline, *, restricted):
    role = "owner" if getattr(scope, "person_role", None) == "owner" else "pi"
    period = getattr(scope, "ledger_period", None)
    conditions = ["q.month = ?" if period else "q.month <= ?"]
    params = [(period or today.isoformat())[:7]]
    if scope.person:
        conditions.extend([f"typeof(q.{role}) = 'text'", f"instr(q.{role}, ?) > 0"])
        params.append(scope.person)
    if restricted:
        conditions.append("assistant_room_allowed(q.room_id)")
    if room_id := getattr(scope, "room_id", None):
        conditions.append("q.room_id = ?")
        params.append(room_id)
    if scope.group:
        conditions.append("q.pi = ?")
        params.append(scope.group)
    if scope.iacuc:
        conditions.append("q.iacuc = ?")
        params.append(scope.iacuc)
    where = " AND ".join(conditions)
    rows = conn.execute(
        f"""SELECT q.id, q.month, q.pi, q.owner, q.iacuc, q.room_id, q.room_name, q.payload, r.payload AS room_payload
            FROM quantity_sheets q LEFT JOIN rooms r ON r.id = q.room_id
            WHERE {where}
            ORDER BY q.month DESC, q.pi, q.iacuc, q.room_id, q.id""",
        params,
    )
    for row in rows:
        check_deadline()
        if (not scope.person or scope.person in split_person_names(row[role])) and _date(
            row["month"] + "-01"
        ) is not None:
            yield row


def _latest_month(conn, scope, today, check_deadline, *, restricted):
    species = getattr(scope, "species", None)
    unclassified = 0
    candidates = _matching_sheets(conn, scope, today, check_deadline, restricted=restricted)
    for month, group in groupby(candidates, key=lambda row: row["month"]):
        matching = []
        for row in group:
            sheet = _payload(row["payload"])
            if species:
                code = _species(sheet, _payload(row["room_payload"]))
                if code != species:
                    unclassified += code is None
                    continue
            matching.append((row, sheet))
            if len(matching) > MAX_MONTH_SHEETS:
                raise QueryLimitError("匹配的数量统计表过多，请指定 IACUC 或完整负责人组合")
        if matching:
            return month, matching, unclassified
    return None, [], unclassified


def has_ledger_records(conn, scope, today, check_deadline, *, restricted=False):
    for row in _matching_sheets(conn, scope, today, check_deadline, restricted=restricted):
        if not scope.species or _species(_payload(row["payload"]), _payload(row["room_payload"])) == scope.species:
            return True
    return False


def _date(value):
    try:
        parsed = date.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed.isoformat() == value else None


def _count(value):
    if type(value) is int and value >= 0:
        return value
    if type(value) is float and value >= 0 and value.is_integer():
        return int(value)
    if isinstance(value, str) and value.isascii() and value.isdecimal() and len(value) <= 15:
        return int(value)
    return None


def _balance(sheet, month, today, check_deadline):
    rows = sheet.get("rows")
    if not isinstance(rows, list):
        return None, None, None, "统计表明细需核查"
    # Opening zero is an editor default. A dated zero is an explicitly saved balance.
    opening = f"{month}-01"
    balances = {
        "animalCount": (_count(sheet.get("initialAnimalCount")) or None, opening),
        "cageCount": (_count(sheet.get("initialCageCount")) or None, opening),
    }
    events = []
    as_of = today.isoformat()
    for row in rows:
        check_deadline()
        if not isinstance(row, dict):
            return None, None, None, "统计表明细需核查"
        movement = any(row.get(key) not in (None, "", 0, "0") for key in ("addedCount", "removedCount"))
        if not movement and all(row.get(key) in (None, "") for key in balances):
            continue
        day = row.get("date")
        if _date(day) is None or day[:7] != month:
            return None, None, None, "数量记录日期需核查"
        if day > as_of:
            continue
        row_id = row.get("id")
        events.append((day, row_id if isinstance(row_id, str) else "", row, movement))
    events.sort(key=lambda event: event[:2])
    for day, _, row, movement in events:
        check_deadline()
        for key in balances:
            if movement or row.get(key) not in (None, ""):
                balances[key] = (_count(row.get(key)), day)
    animals, animal_date = balances["animalCount"]
    cages, cage_date = balances["cageCount"]
    known_dates = [day for value, day in balances.values() if value is not None]
    if not known_dates:
        return None, None, events[-1][0] if events else None, "尚无可核对的结余只数或笼数"
    day = max(known_dates)
    if not events:
        note = "月初登记结余"
    elif animals is not None and cages is not None and animal_date != cage_date:
        note = f"只数登记于 {animal_date}，笼数登记于 {cage_date}"
    elif animals is None:
        note = "缺少可核对的结余只数"
    elif cages is None:
        note = "缺少可核对的结余笼数"
    else:
        note = None
    return animals, cages, day, note


def _scope_key(row):
    return row["pi"] or "", normalize_iacuc_number(row["iacuc"]), row["room_id"]


def _scope_counts(conn, month, sheets, owner, check_deadline, *, restricted):
    scopes = Counter(_scope_key(row) for row, _ in sheets)
    if owner and scopes:
        # Include other sheets in these existing scopes to distinguish a duplicate from a separate balance.
        principals = sorted({key[0] for key in scopes})
        marks = ",".join("?" for _ in principals)
        rooms = " AND assistant_room_allowed(room_id)" if restricted else ""
        scopes = Counter()
        for row in conn.execute(
            f"SELECT pi, iacuc, room_id FROM quantity_sheets WHERE month = ? AND COALESCE(pi, '') IN ({marks}){rooms}",
            [month, *principals],
        ):
            check_deadline()
            scopes[_scope_key(row)] += 1
    return scopes


def _records(month, sheets, scopes, today, check_deadline, *, owner):
    for row, sheet in sheets:
        check_deadline()
        animals, cages, day, note = _balance(sheet, month, today, check_deadline)
        key = _scope_key(row)
        if not key[1] or not key[2]:
            animals = cages = None
            note = "缺少 IACUC 或饲养间标识"
        elif scopes[key] > 1:
            animals = cages = None
            note = "同一负责人、IACUC 和饲养间有多张表，需核对统计范围"
        yield {
            "pi": key[0],
            **({"owner": row["owner"]} if owner else {}),
            "iacuc": key[1],
            "room": row["room_name"],
            "balanceDate": day,
            "recordedAnimals": animals,
            "recordedCages": cages,
            "note": note,
        }


def _groups(rows):
    grouped = defaultdict(list)
    for row in rows:
        grouped[row["pi"]].append(row)
    result = []
    for pi, records in grouped.items():
        animals = [row["recordedAnimals"] for row in records if row["recordedAnimals"] is not None]
        cages = [row["recordedCages"] for row in records if row["recordedCages"] is not None]
        result.append(
            {
                "pi": pi,
                "recordedAnimals": sum(animals) if animals else None,
                "recordedCages": sum(cages) if cages else None,
                "activeCages": None,
                "missingCages": None,
                "recordCount": len(records),
                "missingCount": len(records) - len(animals),
                "missingCageCount": len(records) - len(cages),
            }
        )
    return result


def selected_sheet_balance(conn, sheet_id, period, check_deadline):
    """Re-read the sheet already authorized by the record query, in the same snapshot."""
    row = conn.execute(
        "SELECT iacuc, payload FROM quantity_sheets WHERE id = ? AND month = ?",
        (sheet_id, period["month"]),
    ).fetchone()
    if row is None:
        return None
    animals, cages, day, note = _balance(
        _payload(row["payload"]), period["month"], date.fromisoformat(period["asOf"]), check_deadline
    )
    return {"iacuc": row["iacuc"], "recordedCages": cages, "recordedAnimals": animals, "balanceDate": day, "note": note}


def build_ledger_answer(conn, scope, today, check_deadline, *, restricted=False):
    """Build a one-month ledger answer inside the caller's authorized read snapshot."""
    species = getattr(scope, "species", None)
    owner = getattr(scope, "person_role", None) == "owner"
    period = getattr(scope, "ledger_period", None)
    cutoff = date.fromisoformat(period) if period else today
    month, sheets, unclassified = _latest_month(conn, scope, today, check_deadline, restricted=restricted)
    scopes = _scope_counts(conn, month, sheets, owner, check_deadline, restricted=restricted)
    rows = list(_records(month, sheets, scopes, cutoff, check_deadline, owner=owner))
    targets = [{**SOURCE_TARGET, "sheetId": row["id"]} for row, _ in sheets]
    dates = {
        row["balanceDate"] for row in rows if row["recordedAnimals"] is not None or row["recordedCages"] is not None
    }
    notes = []
    if owner:
        notes.append("按统计表登记的实验负责人筛选，结果保留项目负责人组合。")
    if species:
        notes.append("按饲养间配置的物种筛选。有统计表物种字段时以表内登记为准。")
    if unclassified:
        notes.append(f"有 {unclassified} 张统计表缺少明确或一致的物种配置，未计入。")
    if period:
        notes.append("以所选日期或此前最新登记的结余为准。各表实际登记日期见明细。")
    elif month:
        notes.append("仅汇总所列月份和已核对的登记结余，各表日期见明细。")
    if len(dates) > 1:
        notes.append("各表最近一次登记结余的日期不同。")
    summary = {
        "kind": "current_animals",
        "source": "quantity_sheets",
        "person": scope.person,
        **({"species": animal_label(species)} if species else {}),
        **({"iacuc": scope.iacuc} if scope.iacuc else {}),
        "period": {
            "asOf": cutoff.isoformat(),
            **({"month": (period or month)[:7]} if period or month else {}),
            **({"recordedThrough": max(dates)} if dates else {}),
        },
        "groups": _groups(rows),
        **({"notes": notes} if notes else {}),
        **({"target": targets[0]} if len(targets) == 1 else {}),
    }
    results = []
    if rows:
        columns = (*DETAIL_COLUMNS, ("owner", "实验负责人", "people")) if owner else DETAIL_COLUMNS
        results.append(
            {
                "dataset": "quantity_sheets",
                "label": "数量统计表结余明细",
                "grain": "每行一张数量统计表",
                "columns": [{"key": key, "label": label, "type": kind} for key, label, kind in columns],
                "rows": rows,
                "targets": targets,
                "nextOffset": None,
            }
        )
    return {"summary": summary, "results": results}
