"""Occupancy application transactions."""

import json
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from http import HTTPStatus
from typing import Any

from server_app.cache import invalidate_data_cache, invalidate_data_cache_prefixes, log_perf
from server_app.db import connect_db
from server_app.domains.administration import audit_event, merge_audit_logs, write_audit_events
from server_app.domains.billing import billing_profile_for_occupancy
from server_app.domains.cages import sync_slot_statuses
from server_app.domains.cages.strains import standardize_cage_strain
from server_app.domains.state.audit_diff import build_audit_events, validate_state_write_permission
from server_app.domains.state.entity_rules import validate_entity_references
from server_app.domains.state.occupancy import (
    occupancy_structured_values,
    occupancy_with_snapshots,
    slot_snapshot_context,
)
from server_app.repositories.cage_transactions import read_cage_applications, read_cage_context
from server_app.repositories.infrastructure import update_slot_record
from server_app.repositories.state import upsert_occupancy_record as upsert_occupancy_record_repository
from server_app.runtime_logging import log_stage
from server_app.shared import as_int, clean_text
from server_app.shared.concurrency import StaleWriteError, begin_write, require_current_version, require_exact_version


@dataclass(frozen=True)
class OccupancyCommandPorts:
    normalize_entity_payload: Callable[..., dict[str, Any]]
    insert_entity: Callable[..., None]
    replace_entity: Callable[..., None]
    delete_entity: Callable[..., dict[str, Any]]
    write_perf_summary: Callable[..., dict[str, Any]]


def _stage(name):
    return log_stage("occupancy", name, component="occupancy", slow_only=True)


def upsert_occupancy_record(conn, occupancy):
    return upsert_occupancy_record_repository(conn, occupancy, occupancy_structured_values)


def _invalidate_occupancy_reads():
    invalidate_data_cache("assembled_state")
    invalidate_data_cache_prefixes("bootstrap_summary::", "billing_occupancies::")


def _move_location(state, slot):
    location = slot_snapshot_context(state, slot["id"])
    if not location.get("roomId"):
        raise LookupError("关联的饲养间或笼架不存在")
    rack = next(item for item in state["racks"] if item["id"] == location["rackId"])
    value = location["slotCode"]
    code = value.strip() if isinstance(value, str) else ""
    if not code:
        # Old standard grids may omit code. Match the map's letter-column numbering.
        column = max(1, as_int(slot.get("col")) or 1)
        letters = ""
        while column:
            column, digit = divmod(column - 1, 26)
            letters = chr(65 + digit) + letters
        code = f"{letters}{slot['row']}"
    cage_code = "-".join(part for part in (location["roomName"], str(rack.get("index", 1)).zfill(2), code) if part)
    return {**location, "slotCode": code, "cageCode": cage_code}


def move_occupancy(item_id, payload, actor):
    from_slot_id, to_slot_id = payload.get("fromSlotId"), payload.get("toSlotId")
    if not all(isinstance(slot_id, str) and slot_id.strip() for slot_id in (from_slot_id, to_slot_id)):
        raise ValueError("请选择原笼位和目标笼位")
    if from_slot_id == to_slot_id:
        raise ValueError("目标笼位须与原笼位不同")

    with connect_db() as conn:
        begin_write(conn)
        state = read_cage_context(conn, "occupancies", item_id, {"slotId": to_slot_id})
        occupancies = state["occupancies"]
        previous = next((item for item in occupancies if item.get("id") == item_id), None)
        if previous is None:
            raise LookupError("笼位占用记录不存在")
        slots = {slot["id"]: slot for slot in state["slots"]}
        source = slots.get(previous.get("slotId"))
        if source is None:
            raise LookupError("原笼位不存在")
        source_location = _move_location(state, source)
        allowed_rooms = set(actor.get("roomIds") or [])
        admin = actor["role"] == "admin"
        source_room = source_location["roomId"]
        if not admin and source_room not in allowed_rooms:
            raise PermissionError("不能移动未授权饲养间的笼位")

        destination = slots.get(to_slot_id)
        if destination is None:
            raise LookupError("目标笼位不存在")
        target_location = _move_location(state, destination)
        target_room = target_location["roomId"]
        if not admin and target_room not in allowed_rooms:
            raise PermissionError("不能移动未授权饲养间的笼位")
        if source_room != target_room:
            raise ValueError("请选择同一饲养间内的空笼位")

        require_exact_version(
            previous.get("updatedAt"), payload.get("expectedUpdatedAt"), "原笼位记录已变化，请刷新后重试"
        )
        current = [item for item in occupancies if item.get("status") in ("active", "reserved")]
        if previous.get("status") != "active" or previous.get("slotId") != from_slot_id:
            raise StaleWriteError("原笼位已没有本次选择的在养记录，请刷新后重试")
        if any(item.get("slotId") == from_slot_id and item.get("id") != item_id for item in current):
            raise StaleWriteError("原笼位存在多条当前占用，请核对后重试")
        if destination.get("status") != "empty" or any(item.get("slotId") == to_slot_id for item in current):
            raise StaleWriteError("目标笼位已不是空位，请重新选择")

        updated_at = datetime.now(UTC).isoformat()
        item = {**previous, **target_location, "slotId": to_slot_id, "updatedAt": updated_at}
        validate_entity_references(state, "occupancies", item)
        state["occupancies"] = [item if entry.get("id") == item_id else entry for entry in occupancies]
        sync_slot_statuses(state)
        changed_slots = [slot for slot in state["slots"] if slot["id"] in (from_slot_id, to_slot_id)]
        event = audit_event(
            actor,
            "occupancy.moved",
            "occupancy",
            item_id,
            f"{actor['displayName']} 将笼位占用从 {source_location['cageCode']} 移到 {target_location['cageCode']}",
            [from_slot_id, to_slot_id],
            updated_at,
            previous,
            item,
        )
        upsert_occupancy_record(conn, item)
        for slot in changed_slots:
            update_slot_record(conn, slot)
        write_audit_events(conn, [event])
        conn.commit()

    _invalidate_occupancy_reads()
    return {
        "item": item,
        "affectedSlots": changed_slots,
        "updatedAt": updated_at,
        "auditLogs": merge_audit_logs([], [event]),
    }


def _normalize_changed_strain(item, previous, state):
    if "strainStandard" not in item:
        if previous and "strainStandard" in previous:
            item["strainStandard"] = previous["strainStandard"]
        return
    value = item["strainStandard"]
    if not isinstance(value, str) or (previous and value == previous.get("strainStandard")):
        return
    species = clean_text(item.get("species")) or billing_profile_for_occupancy(item, state)["species"]
    item["strainStandard"] = standardize_cage_strain(value, species) or value


def write_occupancy_entity_state(method, item_id, payload, actor, spec, ports):
    started_at = time.perf_counter()
    status = HTTPStatus.OK
    with connect_db() as conn:
        with _stage("write_lock"):
            begin_write(conn)
        updated_at = datetime.now(UTC).isoformat()
        item = ports.normalize_entity_payload("occupancies", payload, item_id, method, spec["id_prefix"])
        with _stage("context"):
            old_state = read_cage_context(conn, "occupancies", item_id, item)
            state = json.loads(json.dumps(old_state))
        with _stage("validate"):
            old_item = next((item for item in old_state.get("occupancies", []) if item.get("id") == item_id), None)
            item["updatedAt"] = updated_at
            if method == "POST":
                _normalize_changed_strain(item, None, state)
                ports.insert_entity(state, "occupancies", item)
                status = HTTPStatus.CREATED
            elif method == "PUT":
                require_current_version(old_item or {}, payload.get("expectedUpdatedAt"), "笼位占用记录")
                _normalize_changed_strain(item, old_item, state)
                ports.replace_entity(state, "occupancies", item_id, item)
            elif method == "DELETE":
                item = ports.delete_entity(state, "occupancies", item_id)
            else:
                raise ValueError("Unsupported entity write method")

            affected_slot_ids = {
                clean_text((old_item or {}).get("slotId", "")),
                clean_text((item or {}).get("slotId", "")),
            }
            affected_slot_ids.discard("")
            sync_slot_statuses(state)
            validate_state_write_permission(actor, old_state, state)
        with _stage("audit"):
            events = build_audit_events(actor, old_state, state, updated_at)
        saved_item = None
        if method == "DELETE":
            with _stage("persist"):
                conn.execute("DELETE FROM occupancies WHERE id = ?", (item_id,))
        else:
            saved_item = next(
                (entry for entry in state.get("occupancies", []) if entry.get("id") == item.get("id")), item
            )
            with _stage("snapshot"):
                saved_item = occupancy_with_snapshots(saved_item, state, read_cage_applications(conn, [saved_item]))
            with _stage("persist"):
                upsert_occupancy_record(conn, saved_item)

        with _stage("persist"):
            affected_slots = [slot for slot in state.get("slots", []) if slot.get("id") in affected_slot_ids]
            for slot in affected_slots:
                update_slot_record(conn, slot)
        with _stage("audit"):
            write_audit_events(conn, events)
        with _stage("commit"):
            conn.commit()

    _invalidate_occupancy_reads()
    response_item = item if method == "DELETE" else saved_item
    response = {
        "item": response_item,
        "affectedSlots": affected_slots,
        "updatedAt": updated_at,
        "auditLogs": merge_audit_logs([], events),
        "perf": ports.write_perf_summary(started_at, rows_changed=1 + len(affected_slots), method=method),
    }
    log_perf("occupancy.save", started_at, method=method, slot_count=len(affected_slots))
    return response, status
