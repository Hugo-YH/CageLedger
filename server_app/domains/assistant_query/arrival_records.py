"""Attribute verified receipts and movements to a single authorized room and week."""

import json
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta

from server_app.domains.reception.dates import valid_date

from .model import QueryError

ARRIVAL_PAGE_SIZE = 50

# A task is created per confirmed card. Its animalCount can be a default and is
# deliberately absent. For sibling rooms we need only the comparison with the
# selected room to decide whether a receipt's verified quantity is attributable.
_BATCHES = """
SELECT b.id, b.batch_no, b.status, b.room_name,
       CASE WHEN json_type(b.payload, '$.receipts')='array'
            THEN json_extract(b.payload, '$.receipts') END AS receipts,
       (SELECT json_group_array(json_object(
           'receipt', t.source_receipt_id, 'mine', nullif(t.target_room_id,'')=:room,
           'sequence', json_extract(t.payload,'$.cardSequence'), 'qr', json_extract(t.payload,'$.qrId'),
           'status', t.status, 'actual', t.actual_move_in_date, 'plan', t.planned_move_in_date))
        FROM placement_tasks t WHERE t.source_batch_id=b.id) AS tasks,
       CASE WHEN r.source_batch_version=b.updated_at AND b.updated_at!=''
            AND json_type(r.payload, '$.lines')='array' THEN json_extract(r.payload,'$.lines') END AS lines
FROM intake_batches b LEFT JOIN reception_registrations r ON r.batch_id=b.id
WHERE coalesce(json_extract(b.payload,'$.intakePurpose'),'housing') <> 'direct_sampling'
  AND (:species IS NULL OR assistant_animal_species(json_extract(b.payload,'$.species'))=:species)
  AND ((:unique_name AND trim(b.room_name)=:name) OR EXISTS (
      SELECT 1 FROM placement_tasks t WHERE t.source_batch_id=b.id AND t.target_room_id=:room))
ORDER BY b.batch_no, b.id
"""


def _number(value):
    return value if type(value) is int and value >= 0 else None


def _objects(encoded):
    values = json.loads(encoded) if encoded else []
    return [value for value in values if isinstance(value, dict)] if isinstance(values, list) else []


@dataclass
class BatchCount:
    cages: int = 0
    animals: int = 0
    receipts: int = 0
    known_cages: bool = False
    known_animals: bool = False
    missing: set = field(default_factory=set)

    def include(self, cages, animals):
        self.receipts += 1
        for name, value, label in (("cages", cages, "笼数"), ("animals", animals, "只数")):
            if value is None:
                self.missing.add(label)
            else:
                setattr(self, name, getattr(self, name) + value)
                setattr(self, f"known_{name}", True)


def _in_mode(task, mode, start, end):
    if mode == "all":
        return task["status"] in {"pending", "reserved", "active"}
    if mode == "remaining":
        return task["status"] in {"pending", "reserved"} and start <= valid_date(task["plan"]) <= end
    return task["status"] == "active" and start <= valid_date(task["actual"]) <= end


def _receipt_counts(receipt, tasks, lines, batch_room, mode, dates, totals):
    week_start, week_end, source_start, source_end = dates
    receipt_date = valid_date(receipt.get("actualReceiptDate"))
    mine = [t for t in tasks if t["mine"]]
    selected = [t for t in mine if _in_mode(t, mode, week_start, week_end)]
    if mode == "all" and not (source_start <= receipt_date <= source_end):
        if not receipt_date and (mine or (not tasks and batch_room)):
            totals.missing.add("实际接收日期")
        return
    card_count = _number(receipt.get("cardCount"))
    if tasks:
        if batch_room and any(t["mine"] is None for t in tasks):
            totals.missing.add("目标房间")
        if any(task.get("ambiguous") and task["mine"] for task in tasks):
            totals.missing.add("笼卡归属")
        if mode == "moved" and any(t["status"] == "active" and not valid_date(t["actual"]) for t in mine):
            totals.missing.add("实际入房日期")
        if mode == "remaining" and any(
            t["status"] in {"pending", "reserved"} and not valid_date(t["plan"]) for t in mine
        ):
            totals.missing.add("计划入房日期")
        selected = [t for t in selected if not t.get("ambiguous")]
        if card_count is not None and card_count > len(tasks) and batch_room and mode == "all":
            totals.missing.add("笼数")
        if not selected:
            return
        if card_count is not None and card_count < len(tasks):
            # Even the lower bound is not verifiable where more tasks than
            # confirmed cards claim membership of this receipt.
            totals.include(None, None)
            return
        # More receipt cards than recorded tasks means assignment is incomplete.
        # Report the known cards but leave receipt-level animals unattributed.
        if card_count is not None and len(tasks) != card_count:
            totals.missing.add("笼数")
        cages = len(selected)
        whole_receipt = cages == len(tasks) and (card_count is None or cages == card_count)
    elif not batch_room:
        return
    elif mode == "all":
        cages, whole_receipt = card_count, True
    else:
        if source_start <= receipt_date <= source_end:
            totals.missing.add("进驻状态")
        return
    amounts = [_number(line.get("quantity")) for line in lines]
    animals = None
    if whole_receipt and amounts and all(n is not None for n in amounts):
        animals = sum(amounts)
    totals.include(cages, animals)


def _card_tasks(encoded):
    # Card sequence is unique within a batch. Conflicting copies cannot prove
    # which room or receipt owns the card, even if either copy alone would match.
    by_card = defaultdict(list)
    for index, task in enumerate(_objects(encoded)):
        sequence = _number(task["sequence"])
        key = ("sequence", sequence) if sequence else ("qr", task["qr"]) if task["qr"] else ("task", index)
        by_card[key].append(task)
    by_receipt = defaultdict(list)
    for copies in by_card.values():
        first = copies[0]
        fields = ("receipt", "mine", "status", "actual", "plan")
        if any(any(t[k] != first[k] for k in fields) for t in copies[1:]):
            for task in copies:
                by_receipt[task["receipt"]].append({**task, "ambiguous": True})
        else:
            by_receipt[first["receipt"]].append(first)
    return by_receipt


def _linked_lines(receipts, registration):
    ids = Counter(item["id"] for item in receipts if isinstance(item.get("id"), str) and item["id"])
    lines = defaultdict(list)
    line_ids = Counter(
        line["id"] for line in registration if isinstance(line, dict) and isinstance(line.get("id"), str) and line["id"]
    )
    unassigned = False
    for line in registration:
        if not isinstance(line, dict):
            unassigned = True
            continue
        linked, key = line.get("receiptId"), line.get("id")
        if key is not None and (not isinstance(key, str) or line_ids[key] > 1):
            unassigned = True
            continue
        if linked is not None and (not isinstance(linked, str) or (linked and linked not in ids)):
            unassigned = True
            continue
        lines[linked].append(line)
    if len(receipts) == 1 and len(ids) == 1:
        receipt_id = next(iter(ids))
        lines[receipt_id].extend(lines.pop(None, []))
        lines[receipt_id].extend(lines.pop("", []))
    elif lines.get(None) or lines.get(""):
        unassigned = True
    return ids, lines, unassigned


def _batch(row, room_name, dates, mode):
    receipts = _objects(row["receipts"])
    tasks_by_receipt = _card_tasks(row["tasks"])
    registration = json.loads(row["lines"]) if row["lines"] else []
    ids, lines, unassigned = _linked_lines(receipts, registration)
    totals = BatchCount()
    batch_room = room_name is not None and room_name == (row["room_name"] or "").strip()
    for receipt in receipts:
        receipt_id = receipt.get("id") if isinstance(receipt.get("id"), str) else None
        own_lines = lines.get(receipt_id, []) if receipt_id else []
        tasks = tasks_by_receipt.pop(receipt_id, []) if receipt_id else []
        if not receipt_id or ids[receipt_id] > 1:
            if batch_room or any(t["mine"] for t in tasks):
                totals.missing.add("接收明细标识")
            continue
        before = totals.receipts
        _receipt_counts(receipt, tasks, own_lines, batch_room, mode, dates, totals)
        if totals.receipts > before and unassigned:
            totals.missing.add("只数")
    for tasks in tasks_by_receipt.values():
        _receipt_counts({}, tasks, [], False, mode, dates, totals)
    if not receipts and batch_room and row["status"] == "received" and mode == "all":
        totals.missing.add("实际接收日期")
    return totals


def arrival_counts(
    conn, deadline, room, week, mode, species, *, offset=0, limit=ARRIVAL_PAGE_SIZE, receipt_period=None
):
    """Summaries are computed over all matching batches independently of the detail display limit."""
    room_name = room["name"].strip()
    unique = conn.execute("SELECT COUNT(*) FROM rooms WHERE trim(name)=?", (room_name,)).fetchone()[0] == 1
    params = {"room": room["id"], "name": room_name, "unique_name": unique, "species": species}
    dates = tuple((week + timedelta(days=offset)).isoformat() for offset in (0, 6, -7, -1))
    if receipt_period is not None:
        dates = (*dates[:2], receipt_period.start.isoformat(), receipt_period.end.isoformat())
    total = BatchCount()
    issues = Counter()
    details = []
    targets = []
    batches = 0
    for row in conn.execute(_BATCHES, params):
        deadline()
        amounts = _batch(row, room_name if unique else None, dates, mode)
        issues.update(amounts.missing)
        if not amounts.receipts:
            continue
        batches += 1
        total.receipts += amounts.receipts
        total.cages += amounts.cages
        total.animals += amounts.animals
        total.known_cages |= amounts.known_cages
        total.known_animals |= amounts.known_animals
        if offset < batches <= offset + limit:
            targets.append(
                {"view": "reception-list" if row["status"] == "received" else "intake-batches", "batchId": row["id"]}
            )
            details.append(
                {
                    "batch": str(row["batch_no"] or row["id"])[:100],
                    "cages": amounts.cages if amounts.known_cages else None,
                    "animals": amounts.animals if amounts.known_animals else None,
                    "missing": ("、".join(sorted(amounts.missing)) + "待核实") if amounts.missing else "已核实",
                }
            )
    return total, issues, batches, details, targets


def arrival_result(rows, targets, batches, offset, limit):
    return {
        "dataset": "room_arrivals",
        "label": "关联接收批次",
        "grain": "每行一个批次",
        "columns": [
            {"key": key, "label": name, "type": kind}
            for key, name, kind in (
                ("batch", "批次", "text"),
                ("cages", "已核实笼数", "integer"),
                ("animals", "已核实只数", "integer"),
                ("missing", "核对状态", "text"),
            )
        ],
        "rows": rows,
        "targets": targets,
        "nextOffset": offset + limit if offset + limit < batches else None,
    }


def read_arrival_page(conn, deadline, access, scope, offset, limit):
    room_id = scope["roomId"]
    room = conn.execute("SELECT id, name FROM rooms WHERE id=?", (room_id,)).fetchone()
    if not room or (access.restricted and room_id not in access.room_ids):
        raise QueryError("原查询的饲养间不可用，请重新提问。")
    _, _, batches, rows, targets = arrival_counts(
        conn,
        deadline,
        room,
        date.fromisoformat(scope["weekStart"]),
        scope["mode"],
        scope.get("species"),
        offset=offset,
        limit=limit,
    )
    if offset and offset >= batches:
        raise QueryError("这一页已超出当前明细范围，请重新提问。")
    return arrival_result(rows, targets, batches, offset, limit)
