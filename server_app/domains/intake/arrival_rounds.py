"""Quantity-based arrivals. Printed IDs belong to an issue, never to a guessed set of used cards."""

from server_app.domains.intake.purpose import is_direct_sampling
from server_app.domains.intake.rules import CAGE_CARD_QR_CAPACITY, is_cage_card_qr_id
from server_app.shared import new_id


def tracks_arrivals(batch):
    return type(batch.get("receivedQuantity")) is int


def check_arrival_scope(actor, batch, rooms):
    if actor["role"] == "admin":
        return
    matches = [room["id"] for room in rooms if room.get("name") == batch.get("roomName")]
    if len(matches) != 1 or matches[0] not in actor.get("roomIds", []):
        raise PermissionError("不能登记或撤回未授权饲养间的分次接收")


def _positive(value, label):
    if type(value) is not int or value <= 0:
        raise ValueError(f"{label}须为正整数")
    return value


def _per_cage(batch):
    value = batch.get("suggestedAnimalsPerCage")
    if value is not None:
        return _positive(value, "每笼只数")
    species = batch.get("species")
    if species in ("guinea_pig", "rabbit", "monkey", "pig", "dog"):
        return 1
    return 4 if species == "rat" else 5


def current_issue(batch):
    """Return only the cards of the active round, even after an undo left later cards on file."""
    start = batch.get("printCardOffset", 0)
    count = batch.get("remainingCardCount") if tracks_arrivals(batch) else batch.get("finalCardCount")
    _positive(count, "本轮笼卡张数")
    cards = batch.get("cards") or []
    if type(start) is not int or start < 0 or start + count > len(cards):
        raise ValueError("本轮笼卡不完整，请核对打印记录")
    selected = cards[start : start + count]
    if any(not is_cage_card_qr_id(card.get("qrId")) for card in selected):
        raise ValueError("本轮笼卡缺少有效二维码，请先核对")
    return selected


def _issue_remaining(batch, quantity, capacity, allocator):
    # Keep all earlier codes reserved: the operator took an arbitrary subset.
    cards = batch["cards"]
    offset = len(cards)
    count = (quantity + capacity - 1) // capacity
    if count > CAGE_CARD_QR_CAPACITY - len(allocator.used_qr_ids):
        raise ValueError("笼卡短码不足，请核对剩余数量")
    for index in range(1, count + 1):
        qr_id = allocator.next()
        allocator.reserve(qr_id)
        cards.append(
            {
                "id": f"{batch['id']}-card-{offset + index}",
                "index": offset + index,
                "afterReceiptId": batch["receipts"][-1]["id"],
                "label": f"{index}/{count}",
                "suggestedQuantity": "" if index == count and quantity % capacity else str(capacity),
                "qrId": qr_id,
            }
        )
    batch["printCardOffset"] = offset
    # The original reservation count is independent of each print run.
    batch["remainingCardCount"] = count


def record_arrival(batch, request, actual_date, actor, now, allocator):
    if not isinstance(request, dict) or is_direct_sampling(batch) or batch.get("status") != "printed":
        raise ValueError("仅已打印的入驻饲养批次可按只数接收")
    total = _positive(batch.get("quantity"), "预约只数")
    quantity = _positive(request.get("actualQuantity"), "本次实收只数")
    history = batch.get("receipts") or []
    if not tracks_arrivals(batch) and (history or batch.get("confirmedCardCount")):
        raise ValueError("已有旧版接收记录，无法确定剩余只数，请核对原记录")
    received = batch.get("receivedQuantity") or 0
    if received + quantity > total:
        raise ValueError("本次实收只数不能超过剩余只数")
    issued = len(current_issue(batch))
    capacity = _per_cage(batch)
    receipt = {
        "id": new_id("receipt"),
        "actualReceiptDate": actual_date,
        "actualQuantity": quantity,
        "issuedCardCount": issued,
        "printCardOffset": batch.get("printCardOffset", 0),
        "confirmedBy": actor.get("displayName", ""),
        "confirmedAt": now,
    }
    batch["receipts"] = [*history, receipt]
    batch["receivedQuantity"] = received + quantity
    batch["remainingQuantity"] = total - received - quantity
    batch["suggestedAnimalsPerCage"] = capacity
    _issue_remaining(batch, batch["remainingQuantity"], capacity, allocator)
    batch["status"] = "pending_print" if batch["remainingQuantity"] else "received"
    batch["updatedAt"] = now
    return receipt


def undo_arrival(batch):
    history = batch.get("receipts") or []
    if not history:
        raise ValueError("没有可以撤回的到货记录")
    last = history[-1]
    batch["receipts"] = history[:-1]
    batch["receivedQuantity"] -= last["actualQuantity"]
    batch["remainingQuantity"] += last["actualQuantity"]
    batch["remainingCardCount"] = last["issuedCardCount"]
    batch["printCardOffset"] = last["printCardOffset"]
    batch["status"] = "printed"
    current_issue(batch)
