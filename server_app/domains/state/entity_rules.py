"""Pure state entity normalization and reference validation rules."""

import re
from collections.abc import Callable

from server_app.shared import as_int
from server_app.shared.intake_identifiers import (
    identifier_iacucs,
    normalize_intake_batch_no,
    normalize_intake_order_identifiers,
)


def normalize_entity_batch(collection, items, method, normalize_payload: Callable):
    if items is None:
        return []
    if not isinstance(items, list):
        raise ValueError("批量保存内容必须是数组")
    id_prefix = {"rooms": "room", "racks": "rack", "slots": "slot"}[collection]
    return [
        normalize_payload(collection, item, item.get("id") if isinstance(item, dict) else None, method, id_prefix)
        for item in items
    ]


def normalize_id_batch(items, label):
    if items is None:
        return []
    if not isinstance(items, list):
        raise ValueError(f"{label} 必须是数组")
    return [str(item) for item in items if str(item).strip()]


def validate_infrastructure_slot_deletes(state, slot_ids):
    if not slot_ids:
        return
    deleting = set(slot_ids)
    active = [
        item
        for item in state.get("occupancies", [])
        if item.get("slotId") in deleting and item.get("status") in ("active", "reserved")
    ]
    if active:
        raise ValueError("不能移除仍在用或已预约的笼位")


def empty_state():
    return {
        "baseRate": 4.5,
        "billingMonth": "",
        "billingIacuc": "",
        "rooms": [],
        "racks": [],
        "slots": [],
        "occupancies": [],
        "placementTasks": [],
        "billingRules": [],
        "adjustments": [],
        "intakeBatches": [],
        "auditLogs": [],
    }


def normalize_entity_payload(collection, payload, item_id, method, id_prefix, new_id: Callable):
    if method == "DELETE":
        return {}
    if not isinstance(payload, dict):
        raise ValueError("Request body must be a JSON object")
    item = dict(payload.get("item") if isinstance(payload.get("item"), dict) else payload)
    if method == "POST":
        item["id"] = str(item.get("id") or new_id(id_prefix))
        if collection == "intakeBatches" and item.get("intakePurpose") == "direct_sampling" and not item.get("status"):
            item["status"] = "pending_receipt"
        if (
            collection == "intakeBatches"
            and item.get("intakePurpose", "housing") == "housing"
            and item.get("status") == "pending_receipt"
        ):
            raise ValueError("普通饲养批次不能使用待接收状态")
    else:
        if not item_id:
            raise ValueError("Entity id is required")
        item["id"] = item_id
    if collection == "intakeBatches":
        item = normalize_intake_order_identifiers(item, preserve_missing=True)
        if "batchNo" in item:
            item["batchNo"] = normalize_intake_batch_no(item["batchNo"])
    validate_entity_payload(collection, item)
    return item


def validate_entity_payload(collection, item):
    if not item.get("id"):
        raise ValueError("实体 id 不能为空")
    required = {
        "rooms": (("name", "饲养间名称不能为空"),),
        "racks": (("roomId", "笼架必须关联饲养间"), ("name", "笼架名称不能为空")),
        "occupancies": (("slotId", "占用记录必须关联笼位"),),
        "placementTasks": (
            ("sourceBatchId", "来源批次不能为空"),
            ("sourceReceiptId", "来源接收记录不能为空"),
            ("plannedMoveInDate", "计划入驻日期不能为空"),
        ),
        "billingRules": (("unit", "计费规则单位不能为空"),),
        "adjustments": (("targetType", "减免规则目标类型不能为空"), ("targetId", "减免规则目标不能为空")),
        "intakeBatches": (
            ("supplier", "购买单位不能为空"),
            ("iacuc", "IACUC 编号不能为空"),
            ("pi", "项目负责人不能为空"),
            ("owner", "实验负责人不能为空"),
            ("status", "批次状态不能为空"),
        ),
    }
    for key, message in required.get(collection, ()):
        require_text(item, key, message)
    if collection == "slots":
        require_text(item, "rackId", "笼位必须关联笼架")
        if item.get("status", "empty") not in ("empty", "reserved", "active"):
            raise ValueError("笼位状态只能是 empty、reserved 或 active")
    elif collection == "racks":
        if "slotNumbering" in item and (item["slotNumbering"] != "manual" or "slotNumberStart" in item):
            raise ValueError("笼位编号规则无效")
        if "slotNumberStart" in item:
            start = item["slotNumberStart"]
            if type(start) is not int or not 1 <= start <= 2**53 - 1:
                raise ValueError("笼位起始序号必须为有效正整数")
    elif collection == "occupancies" and item.get("status") not in ("reserved", "active", "ended"):
        raise ValueError("占用状态只能是 reserved、active 或 ended")
    elif collection == "placementTasks" and item.get("status") not in ("pending", "reserved", "active", "cancelled"):
        raise ValueError("待进驻状态只能是 pending、reserved、active 或 cancelled")
    elif collection == "intakeBatches":
        if len(identifier_iacucs(item)) > 1:
            raise ValueError("不同IACUC的饲养需求请分开登记")
        quantity_value = item.get("quantity")
        purpose = item.get("intakePurpose", "housing")
        if purpose not in ("housing", "direct_sampling"):
            raise ValueError("接收用途只能是 housing 或 direct_sampling")
        direct_quantity_is_valid = not isinstance(quantity_value, bool) and bool(
            re.fullmatch(r"[1-9]\d*", str(quantity_value).strip())
        )
        if purpose == "direct_sampling" and not direct_quantity_is_valid:
            raise ValueError("动物数量必须大于 0")
        quantity = as_int(quantity_value) if direct_quantity_is_valid or purpose == "housing" else None
        if purpose == "direct_sampling" and (quantity is None or quantity <= 0):
            raise ValueError("动物数量必须大于 0")
        if purpose == "housing" and quantity is not None and quantity <= 0:
            raise ValueError("动物数量必须大于 0")
        if purpose == "housing":
            require_text(item, "roomName", "房间不能为空")
        elif item.get("status") not in ("draft", "pending_receipt", "received"):
            raise ValueError("直接取材批次状态只能是草稿、待接收或已接收")


def require_text(item, key, message):
    if not str(item.get(key, "")).strip():
        raise ValueError(message)


def validate_entity_references(state, collection, item):
    if collection in ("placementTasks", "occupancies"):
        source_batch_id = item.get("sourceBatchId")
        if collection == "occupancies" and not source_batch_id:
            task = next(
                (task for task in state.get("placementTasks", []) if task.get("id") == item.get("placementTaskId")), {}
            )
            source_batch_id = task.get("sourceBatchId")
        if source_batch_id and any(
            batch.get("id") == source_batch_id and batch.get("intakePurpose") == "direct_sampling"
            for batch in state.get("intakeBatches", [])
        ):
            raise ValueError("直接取材批次不能创建待进驻任务或笼位占用")
    if collection == "racks" and not entity_exists(state, "rooms", item.get("roomId")):
        raise ValueError("关联的饲养间不存在")
    if collection == "slots" and not entity_exists(state, "racks", item.get("rackId")):
        raise ValueError("关联的笼架不存在")
    if collection == "occupancies" and not entity_exists(state, "slots", item.get("slotId")):
        raise ValueError("关联的笼位不存在")
    if (
        collection == "placementTasks"
        and item.get("targetRoomId")
        and not entity_exists(state, "rooms", item.get("targetRoomId"))
    ):
        raise ValueError("关联的目标饲养间不存在")


def entity_exists(state, collection, item_id):
    return any(item.get("id") == item_id for item in state.get(collection, []))
