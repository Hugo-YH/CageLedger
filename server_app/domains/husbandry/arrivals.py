"""Only completed housing receipts can suggest purchases. A suggestion never moves an animal."""

import json
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache, partial

from server_app.domains.iacuc.rules import normalize_iacuc_number
from server_app.domains.intake.animal_species import animal_label, canonical_species
from server_app.domains.reception.dates import valid_date
from server_app.shared.quantity_balances import row_count

from . import repository as repo
from .projection import digest as digest
from .projection import report_blocks


def today():
    return datetime.now(timezone(timedelta(hours=8))).date().isoformat()


def norm(text):
    if isinstance(text, str) and text.isalnum():
        return text.upper()
    return normalize_iacuc_number(text).upper()


def expected_date(day, facility, species):
    if not day or facility not in ("zhujiang", "bioisland") or (facility == "bioisland" and not species):
        return ""
    actual = date.fromisoformat(day)
    delay = 7 - actual.weekday() if facility == "zhujiang" else (0 if species == "monkey" else 7)
    try:
        return (actual + timedelta(days=delay)).isoformat()
    except OverflowError:
        return ""


def _records(raw):
    if not raw:
        return []
    values = json.loads(raw)
    return [item for item in values if isinstance(item, dict)] if isinstance(values, list) else []


def _events(batch):
    receipts = _records(batch["receipts"])
    lines = _records(batch["entries"]) if batch["source_batch_version"] == batch["updated_at"] else []
    if not receipts:
        yield "legacy-0", "", None if batch["registered"] else row_count(batch["quantity"]), False, False, None
        return
    # Attribute each registration line only once. A partially attributed split
    # must never get a batch total on every delivery.
    split = len(receipts) > 1
    totals = defaultdict(int)
    for line in lines:
        quantity = row_count(line.get("quantity"))
        if quantity is None:
            totals.clear()
            break
        totals[line.get("receiptId") if split else None] += quantity
    assigned = bool(totals)
    if split:
        ids = {r.get("id") for r in receipts}
        assigned = all(ids) and len(ids) == len(receipts) and ids == totals.keys()
    for i, receipt in enumerate(receipts):
        key = receipt.get("id") or f"legacy-{i}"
        day = valid_date(receipt.get("actualReceiptDate"))
        verified = assigned and bool(day)
        amount = (
            totals[key if split else None]
            if verified
            else (None if split or batch["registered"] else row_count(batch["quantity"]))
        )
        actual = row_count(receipt.get("actualQuantity"))
        if not batch["registered"] and actual is not None:
            # A quantity recorded on arrival is still unverified until certificate registration.
            amount = actual
        yield key, day, amount, verified, split and not assigned and actual is None, actual


def _location(batch, rooms, by_name, tasks):
    if not tasks:
        names = by_name[batch["room_name"].strip() if batch["room_name"] else ""]
        return rooms.get(next(iter(names)), {}) if len(names) == 1 else {}, "", False
    choices = {t[0] for t in tasks}
    room = rooms.get(next(iter(choices)), {}) if len(choices) == 1 else {}
    days = {valid_date(t[1]) if t[2] == "active" else "" for t in tasks}
    moved = next(iter(days)) if len(days) == 1 else ""
    return room, moved, len(days) > 1 or len(choices) > 1


def _receipt_status(source, events, start, cutoff):
    amount = source["quantity"]
    problems = []
    if not source["receiptDate"]:
        problems.append("缺实际接收日期")
    if not source["expectedDate"]:
        problems.append("日期或房间归属待核")
    if source["ambiguous"]:
        problems.append("分次接收或入驻归属待核")
    if not source["verified"]:
        problems.append("实收数量待核")
    moved = used = 0
    if events:
        if any(m["version"] != source["version"] for m in events):
            problems.append("已登记后来源变更")
        moved = sum(m["quantity"] for m in events if m["kind"] == "购入")
        used = sum(m["quantity"] for m in events if m["kind"] != "继续隔离")
    left = amount - used if amount is not None else None
    if left is not None and left < 0:
        problems.append("已分配数量超过来源数量")
    rabbit = source["facility"] == "bioisland" and source["species"] == "兔"
    tracked = bool(rabbit and source["receiptDate"] >= start and source["verified"] and not problems)
    isolated = None
    if tracked:
        if not left:
            isolated = 0
        elif not moved and source["expectedDate"] > cutoff:
            isolated = left
        elif any(e["kind"] == "继续隔离" and e["quantity"] >= left for e in events):
            isolated = left
        else:
            problems.append("隔离差额待核")
    elif rabbit and source["receiptDate"] < start:
        problems.append("启用前隔离存量未盘点")
    if not rabbit and left and left > 0 and source["expectedDate"] and source["expectedDate"] <= cutoff:
        problems.append("待入驻或数量有差异")
    return dict(
        remaining=left,
        moved=moved,
        isolated=isolated,
        issue="、".join(problems),
        canReview=tracked and bool(left and left > 0),
    )


def _balance(source, events, start, cutoff):
    # The projection just created this source and signed its original fields.
    source.update(
        trackingStart=start,
        **_receipt_status(source, events, start, cutoff),
        movements=events,
        revision=digest([source["version"], events]),
    )
    return source


def arrivals(conn, cutoff, *, iacuc="", exclude="", rooms=None, report_version=None, include_open=False):
    rooms = repo.rooms(conn) if rooms is None else rooms
    names = defaultdict(set)
    for rid, room in rooms.items():
        names[room["name"].strip()].add(rid)
    tasks = repo.task_groups(conn, iacuc)
    movements = repo.movements(conn, exclude)
    start = repo.activated(conn)
    project = partial(
        _project, rooms, names, tasks, movements, start, cutoff, iacuc, lru_cache(maxsize=512)(expected_date)
    )
    cursor = repo.batches(conn, iacuc, include_open=include_open)
    # Purchase checks, exports and write transactions always compute directly.
    if (
        report_version is not None
        and conn.in_transaction
        and not conn.total_changes
        and conn.execute("PRAGMA query_only").fetchone()[0]
    ):
        context = (rooms, list(tasks.items()), movements, start, cutoff, iacuc, exclude)
        return report_blocks(cursor, context, project, report_version)
    return project(cursor)


def _project(rooms, names, tasks, movements, start, cutoff, iacuc, expected, batches):
    normalize = lru_cache(maxsize=256)(norm)
    species_code = lru_cache(maxsize=128)(canonical_species)
    label = lru_cache(maxsize=128)(animal_label)
    for b in batches:
        ethics = normalize(b["iacuc"] or "")
        if iacuc and ethics != iacuc:
            continue
        species = species_code(b["species"])
        for receipt, day, qty, verified, split, actual_quantity in _events(b):
            if day > cutoff or (b["incomplete"] and (not day or not actual_quantity)):
                continue
            room, actual, unclear = _location(b, rooms, names, tasks.get((b["id"], receipt), ()))
            facility = room.get("facility", "")
            sid = digest([b["id"], receipt])
            source = dict(
                batchId=b["id"],
                sourceId=sid,
                batchNo=b["batch_no"],
                roomId=room.get("id", ""),
                roomName=room.get("name") or b["room_name"] or "",
                facility=facility,
                species=label(species) or "",
                iacuc=ethics,
                pi=b["pi"] or "",
                receiptDate=day,
                expectedDate=actual or expected(day, facility, species),
                quantity=qty,
                verified=verified,
                ambiguous=split or unclear or bool(actual and day and actual < day),
                receiptId=receipt,
            )
            source["version"] = digest([source, b["updated_at"], b["registered"]])
            # These observations affect report freshness but must not invalidate
            # previously signed purchase links or allow an unfinished order to move.
            if actual_quantity is not None:
                source["actualQuantity"] = actual_quantity
            if b["incomplete"]:
                yield dict(source, incomplete=True, canReview=False)
                continue
            yield _balance(source, [m for m in movements.get(sid, ()) if m["date"] <= cutoff], start, cutoff)


def candidates(conn, month, iacuc, room_id, sheet_id="", as_of=None):
    as_of = as_of or today()
    ethics = norm(iacuc)
    if not valid_date(month + "-01") or not room_id or not ethics:
        raise ValueError("请选择月份、饲养间和 IACUC")
    other = any(norm(r["iacuc"]) == ethics and r["id"] != sheet_id for r in repo.matches(conn, month, room_id))
    results = []
    for r in arrivals(conn, as_of, iacuc=ethics, exclude=sheet_id):
        if r["roomId"] != room_id or not r["receiptDate"] or r["receiptDate"][:7] > month:
            continue
        if r["remaining"] == 0:
            continue
        due = r["expectedDate"]
        auto = bool(
            due
            and due[:7] == month
            and due <= as_of
            and not other
            and not r["ambiguous"]
            and r["remaining"]
            and r["remaining"] > 0
            and not r["movements"]
            and r["quantity"] is not None
        )
        results.append(
            {
                k: r[k]
                for k in (
                    "sourceId",
                    "batchNo",
                    "version",
                    "receiptDate",
                    "expectedDate",
                    "quantity",
                    "verified",
                    "remaining",
                    "issue",
                )
            }
            | {"auto": auto, "multiple": other, "future": due > as_of, "ambiguous": r["ambiguous"]}
        )
    return {"items": sorted(results, key=lambda x: (x["expectedDate"], x["batchNo"]), reverse=True), "today": as_of}
