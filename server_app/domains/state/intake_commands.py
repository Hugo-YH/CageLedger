"""Intake batch application transactions."""

import copy
import hashlib
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from http import HTTPStatus
from typing import Any

from server_app.cache import invalidate_data_cache, invalidate_data_cache_prefixes, log_perf
from server_app.db import connect_db
from server_app.domains.administration import audit_event, merge_audit_logs, write_audit_events
from server_app.domains.husbandry.repository import has_links as has_husbandry_links
from server_app.domains.intake.arrival_rounds import check_arrival_scope, record_arrival, tracks_arrivals, undo_arrival
from server_app.domains.intake.duplicates import (
    IntakeDuplicateConfirmationRequired,
    confirm_duplicate_identifiers,
    duplicate_confirmation_event,
)
from server_app.domains.intake.purpose import is_direct_sampling
from server_app.domains.intake.recognition_evidence import sanitize_evidence
from server_app.domains.intake.recognition_images import ImageWriteSession
from server_app.domains.intake.recognition_merge import confirmed_merge
from server_app.domains.intake.recognition_reconciliation import append_round, confirmed_supplement, preview
from server_app.domains.intake.recognition_uploads import acknowledge_saved_images, request_images
from server_app.domains.intake.rules import CageCardQrAllocator, reservation_code
from server_app.domains.intake.service import intake_receipt_total
from server_app.domains.quarantine.workflow import intake_links
from server_app.domains.reception.certificate_repository import registration_summaries
from server_app.domains.state.audit_diff import build_audit_events, validate_state_write_permission
from server_app.domains.state.entity_mutations import intake_batch_activity
from server_app.repositories.entities import (
    delete_intake_batch as delete_intake_batch_repository,
)
from server_app.repositories.entities import (
    delete_placement_task as delete_placement_task_repository,
)
from server_app.repositories.entities import (
    upsert_intake_batch as upsert_intake_batch_repository,
)
from server_app.repositories.entities import (
    upsert_placement_task as upsert_placement_task_repository,
)
from server_app.repositories.intake_codes import CardReservations, refresh_codes
from server_app.repositories.intake_transactions import (
    read_intake_batches_for_write,
    read_intake_context,
)
from server_app.runtime_logging import log_stage
from server_app.shared import as_int, clean_text, new_id
from server_app.shared.concurrency import begin_write, require_current_version, require_exact_version


@dataclass(frozen=True)
class IntakeCommandPorts:
    normalize_entity_payload: Callable[..., dict[str, Any]]
    insert_entity: Callable[..., None]
    replace_entity: Callable[..., None]
    delete_entity: Callable[..., dict[str, Any]]
    confirm_intake_receipt: Callable[..., tuple]
    write_perf_summary: Callable[..., dict[str, Any]]


def _save_stage(stage):
    return log_stage("intake_save", stage, component="intake", slow_only=True)


def _card_allocator(conn, exclude_batch_id):
    with log_stage("intake_codes", "refresh", component="intake", slow_only=True):
        refresh_codes(conn, reservation_code)
    return CageCardQrAllocator(set(), reservations=CardReservations(conn, exclude_batch_id))


def write_intake_batch_entity_state(method, item_id, payload, actor, spec, ports):
    started_at = time.perf_counter()
    status = HTTPStatus.OK
    images = (
        request_images(payload, actor["id"], raw_key="recognitionImages", refs_key="recognitionImageRefs")
        if method != "DELETE"
        else []
    )
    with ImageWriteSession() as image_writer, connect_db() as conn:
        with _save_stage("prepare_images"):
            image_writer.prepare(images)
        with _save_stage("write_lock"):
            begin_write(conn)
        updated_at = datetime.now(UTC).isoformat()
        normalized_payload = dict(payload)
        raw_item = dict(payload.get("item") if isinstance(payload.get("item"), dict) else payload)
        target_id = str(raw_item.get("id") or new_id(spec["id_prefix"])) if method == "POST" else item_id
        if method == "POST":
            raw_item["id"] = target_id
        with _save_stage("related_records"):
            old_state = read_intake_context(conn, [target_id])
            state = copy.deepcopy(old_state)
        existing = next((entry for entry in old_state.get("intakeBatches", []) if entry.get("id") == item_id), None)
        if existing and tracks_arrivals(existing):
            raise ValueError("分次接收批次已关联历史笼卡，不能直接编辑或删除，请核对接收记录")
        if tracks_arrivals(raw_item) or "printCardOffset" in raw_item:
            raise ValueError("分次接收进度只能通过确认接收操作更新")
        merge_changes = None
        round_incoming = None
        review_merge = (
            isinstance(payload.get("recognitionMerge"), dict) and payload["recognitionMerge"].get("reviewVersion") == 2
        )
        if "recognitionMerge" in payload:
            if method != "PUT" or (images and not review_merge):
                raise ValueError("文字补充合并只能更新已有预约，请先核对合并预览")
            if review_merge:
                raw_item, merge_changes, round_incoming = confirmed_supplement(
                    conn, actor, existing, payload["recognitionMerge"], payload.get("expectedUpdatedAt"), images
                )
            else:
                raw_item, merge_changes = confirmed_merge(
                    conn, existing, payload["recognitionMerge"], payload.get("expectedUpdatedAt")
                )
        if method == "PUT" and existing and "orderNo" in existing and "orderNo" not in raw_item:
            raw_item["orderNo"] = existing["orderNo"]
        raw_item.pop("recognitionImages", None)
        raw_item.pop("recognitionImageRefs", None)
        # Only server-owned metadata may reference persisted images. Old clients
        # omitting provenance retain the existing record instead of removing it.
        old_recognition = (existing or {}).get("recognition") or {}
        old_images = old_recognition.get("images", []) if isinstance(old_recognition, dict) else []
        evidence = sanitize_evidence(raw_item.get("recognition") or old_recognition or None)
        raw_item.pop("recognition", None)
        if evidence is not None:
            evidence["images"] = old_images
            # Historical rounds and persisted image identities are server-owned.
            evidence.pop("recognitionRounds", None)
            if old_recognition.get("recognitionRounds"):
                evidence["recognitionRounds"] = copy.deepcopy(old_recognition["recognitionRounds"])
            if isinstance(old_recognition, dict) and old_recognition.get("imageIds"):
                evidence["imageIds"] = old_recognition["imageIds"]
            raw_item["recognition"] = evidence
        if method == "PUT" and existing and "intakePurpose" not in raw_item:
            raw_item["intakePurpose"] = existing.get("intakePurpose", "housing")
        normalized_payload["item"] = raw_item
        item = ports.normalize_entity_payload("intakeBatches", normalized_payload, item_id, method, spec["id_prefix"])
        item["updatedAt"] = updated_at
        if method == "POST":
            ports.insert_entity(state, "intakeBatches", item, card_allocator=_card_allocator(conn, item["id"]))
            status = HTTPStatus.CREATED
        elif method == "PUT":
            require_current_version(existing or {}, payload.get("expectedUpdatedAt"), "待接收批次")
            ports.replace_entity(state, "intakeBatches", item_id, item, card_allocator=_card_allocator(conn, item_id))
        elif method == "DELETE":
            item = ports.delete_entity(state, "intakeBatches", item_id)
        else:
            raise ValueError("Unsupported entity write method")

        validate_state_write_permission(actor, old_state, state)
        confirmation = None
        if method != "DELETE" and payload.get("checkDuplicates") is True and not review_merge:
            candidate = next(entry for entry in state["intakeBatches"] if entry.get("id") == item["id"])
            try:
                confirmation = confirm_duplicate_identifiers(
                    conn, candidate, item_id if method == "PUT" else "", payload.get("duplicateConfirmation")
                )
            except IntakeDuplicateConfirmationRequired as exc:
                if payload.get("reviewVersion") == 2:
                    exc.details["review"] = preview(
                        conn,
                        actor,
                        {"item": normalized_payload["item"], "excludeId": item_id if method == "PUT" else ""},
                        images=images,
                    )
                raise
        added_images = []
        if review_merge:
            candidate = next(entry for entry in state["intakeBatches"] if entry.get("id") == item["id"])
            metadata, added_images = image_writer.save(candidate["id"], images, old_images, updated_at, by_content=True)
            append_round(candidate, round_incoming, images, metadata, merge_changes, updated_at)
        elif images:
            candidate = next(entry for entry in state["intakeBatches"] if entry.get("id") == item["id"])
            metadata, added_images = image_writer.save(candidate["id"], images, old_images, updated_at)
            inputs = (evidence or {}).get("inputImages") or [
                {"name": image.name, "sha256": hashlib.sha256(image.body).hexdigest()} for image in images
            ]
            ordered_ids = [
                next(
                    (
                        meta["id"]
                        for meta in metadata
                        if meta["name"] == image["name"] and meta["sha256"] == image["sha256"]
                    ),
                    "",
                )
                for image in inputs
            ]
            candidate["recognition"] = {
                **(evidence or sanitize_evidence({})),
                "images": metadata,
                "imageIds": ordered_ids,
            }
            if "" in ordered_ids:
                warning = "部分识别所用原图未留档，请重新添加识别时的图片或重新识别；新添加图片不会替代旧识别依据。"
                candidate["recognition"]["warnings"] = [
                    *(evidence or {}).get("warnings", []),
                    warning,
                ]
                if review := candidate["recognition"].get("review"):
                    candidate["recognition"]["review"] = {**review, "reminders": [*review["reminders"], warning]}
        with _save_stage("audit_diff"):
            events = build_audit_events(actor, old_state, state, updated_at)
        if merge_changes is not None:
            events.append(
                audit_event(
                    actor,
                    "intake_batch.recognition_merged",
                    "intake_batch",
                    item["id"],
                    f"{actor['displayName']} 核对后补充预约图文 {item.get('batchNo', '')}"
                    if review_merge
                    else f"{actor['displayName']} 核对图片后合并预约文字 {item.get('batchNo', '')}",
                    [],
                    updated_at,
                    {"updatedAt": existing.get("updatedAt")},
                    {
                        "changes": merge_changes,
                        "rawMessage": payload["recognitionMerge"]["incoming"].get("rawMessage", ""),
                        **({"resolutions": payload["recognitionMerge"].get("resolutions", {})} if review_merge else {}),
                    },
                )
            )
        if confirmation:
            events.append(duplicate_confirmation_event(actor, item, confirmation, updated_at))
        if added_images:
            events.append(
                audit_event(
                    actor,
                    "intake_batch.recognition_images_added",
                    "intake_batch",
                    item["id"],
                    f"{actor['displayName']} 为待接收批次 {item.get('batchNo', '')} 留档 {len(added_images)} 张预约来源图片",
                    [],
                    updated_at,
                    None,
                    {"images": added_images},
                )
            )
        if method == "DELETE":
            if has_husbandry_links(conn, item_id):
                raise ValueError("批次已有饲养购入或隔离核对记录，不能删除")
            delete_intake_batch_repository(conn, item_id)
            conn.execute("DELETE FROM placement_tasks WHERE source_batch_id = ?", (item_id,))
        else:
            saved_item = next(
                (entry for entry in state.get("intakeBatches", []) if entry.get("id") == item.get("id")), item
            )
            with _save_stage("persist_batch"):
                upsert_intake_batch_repository(conn, saved_item)
            item = saved_item
            next_task_ids = {
                task.get("id")
                for task in state.get("placementTasks", [])
                if task.get("sourceBatchId") == item.get("id")
            }
            old_task_ids = {
                task.get("id")
                for task in old_state.get("placementTasks", [])
                if task.get("sourceBatchId") == item.get("id")
            }
            for task_id in sorted(old_task_ids - next_task_ids):
                delete_placement_task_repository(conn, task_id)
            for task in state.get("placementTasks", []):
                if task.get("sourceBatchId") == item.get("id"):
                    upsert_placement_task_repository(conn, task)
        with _save_stage("audit_write"):
            write_audit_events(conn, events)
        with _save_stage("commit"):
            conn.commit()
            image_writer.committed = True
        if images:
            acknowledge_saved_images(payload, actor["id"])

    invalidate_data_cache("assembled_state")
    invalidate_data_cache_prefixes(
        "bootstrap_summary::",
        "billing_occupancies::",
        "intake_batches::",
        "placement_tasks::",
        "dashboard_overview::",
    )
    response = {
        "item": item,
        "updatedAt": updated_at,
        "auditLogs": merge_audit_logs([], events),
        "perf": ports.write_perf_summary(started_at, rows_changed=1, method=method),
    }
    if method != "DELETE":
        response["placementTasks"] = [
            task for task in state.get("placementTasks", []) if task.get("sourceBatchId") == item.get("id")
        ]
        response["perf"] = ports.write_perf_summary(
            started_at, rows_changed=1 + len(response["placementTasks"]), method=method
        )
    log_perf("intake_batch.save", started_at, method=method, tasks=len(response.get("placementTasks", [])))
    return response, status


def persist_intake_receipt_confirmation(batch_id, body, actor, ports):
    started_at = time.perf_counter()
    with connect_db() as conn:
        begin_write(conn)
        updated_at = datetime.now(UTC).isoformat()
        old_state = read_intake_context(conn, [batch_id])
        state = copy.deepcopy(old_state)
        batch, receipt, tasks = ports.confirm_intake_receipt(state, batch_id, body, actor)
        events = build_audit_events(actor, old_state, state, updated_at)
        upsert_intake_batch_repository(conn, batch)
        for task in tasks:
            upsert_placement_task_repository(conn, task)
        write_audit_events(conn, events)
        conn.commit()
    invalidate_data_cache("assembled_state")
    invalidate_data_cache_prefixes(
        "bootstrap_summary::",
        "billing_occupancies::",
        "intake_batches::",
        "placement_tasks::",
        "dashboard_overview::",
    )
    log_perf("intake_batch.confirm", started_at, tasks=len(tasks))
    return {
        "batch": batch,
        "receipt": receipt,
        "tasks": tasks,
        "updatedAt": updated_at,
        "auditLogs": merge_audit_logs([], events),
        "perf": ports.write_perf_summary(started_at, rows_changed=1 + len(tasks), tasks=len(tasks)),
    }


def intake_batch_action_ids(body):
    raw_ids = body.get("ids")
    if not isinstance(raw_ids, list):
        raise ValueError("请选择待处理批次")
    ids = []
    for raw_id in raw_ids:
        batch_id = clean_text(raw_id)
        if batch_id and batch_id not in ids:
            ids.append(batch_id)
    if not ids:
        raise ValueError("请选择待处理批次")
    return ids


def require_intake_batch_versions(batch_ids, batches, versions, message):
    if (
        not isinstance(versions, dict)
        or set(versions) != set(batch_ids)
        or any(not isinstance(value, str) for value in versions.values())
    ):
        raise ValueError("请提供所选批次的完整版本")
    for batch_id in batch_ids:
        require_exact_version(batches[batch_id].get("updatedAt"), versions[batch_id], message)


def _revert_receipt(batch, tasks, occupancies):
    if occupancies or any(
        task.get("status") != "pending" or task.get("reservedOccupancyId") or task.get("actualMoveInDate")
        for task in tasks
    ):
        raise ValueError("已有预留、入驻或占用记录，请先处理相关记录")

    receipts = batch.get("receipts") or []
    if not isinstance(receipts, list) or any(not isinstance(item, dict) for item in receipts):
        raise ValueError("接收明细格式异常，请先核对现有记录")
    canceled = set()
    if receipts:
        last = receipts[-1]
        last_count = as_int(last.get("cardCount")) or 0
        added_on_receipt = last.get("confirmedAt") == batch.get("updatedAt")
        final_count = as_int(batch.get("finalCardCount")) or 0
        # A legacy card-count confirmation can finish a batch after earlier partial receipts.
        # Only the last confirmation and its own pending tasks should be undone.
        if final_count > 0 and intake_receipt_total(batch, as_int) >= final_count:
            if (
                not added_on_receipt
                or last_count <= 0
                or not last.get("id")
                or any(not task.get("sourceReceiptId") for task in tasks)
            ):
                raise ValueError("已有完整的分次接收记录，无法确定本次需要撤回的接收明细")
            canceled = {task["id"] for task in tasks if task.get("sourceReceiptId") == last["id"]}
            batch["receipts"] = receipts[:-1]
            batch["confirmedCardCount"] = intake_receipt_total(batch, as_int)
            batch["remainingCardCount"] = max(final_count - batch["confirmedCardCount"], 0)
        elif added_on_receipt and "cardCount" not in last:
            # Current bulk marking only appends a date, and may reuse a previous receipt date.
            batch["receipts"] = receipts[:-1]
    batch["status"] = "pending_receipt" if is_direct_sampling(batch) else "printed"
    return canceled


def persist_intake_batch_status_reversal(body, actor):
    started_at = time.perf_counter()
    action = body.get("action")
    if action not in ("receipt", "print"):
        raise ValueError("请选择撤回接收或撤回打印")
    batch_ids = intake_batch_action_ids(body)
    receipt = action == "receipt"
    required_status = "received" if receipt else "printed"
    label = "撤回接收" if receipt else "撤回打印"
    with connect_db() as conn:
        begin_write(conn)
        old_state = read_intake_context(conn, batch_ids)
        originals = {batch["id"]: batch for batch in old_state["intakeBatches"]}
        if any(batch_id not in originals for batch_id in batch_ids):
            raise LookupError("所选批次不存在，请刷新列表")
        require_intake_batch_versions(
            batch_ids, originals, body.get("expectedVersions"), f"所选批次已更新，请刷新列表后重新{label}"
        )
        registrations = registration_summaries(conn, batch_ids) if receipt else {}
        quarantine = intake_links(conn, batch_ids) if receipt else {}
        updated_at = datetime.now(UTC).isoformat()
        batches = []
        canceled = set()
        for batch_id in batch_ids:
            batch = dict(originals[batch_id])
            name = batch.get("batchNo") or batch_id
            split = tracks_arrivals(batch)
            if split:
                check_arrival_scope(actor, batch, old_state["rooms"])
            if batch.get("status") != required_status and not (receipt and split):
                raise ValueError(f"批次 {name} 当前状态不支持{label}")
            tasks, occupancies = intake_batch_activity(old_state, batch_id)
            try:
                if receipt:
                    if has_husbandry_links(conn, batch_id):
                        raise ValueError("已有饲养购入或隔离核对记录，请先核对关联数据")
                    if batch_id in registrations:
                        raise ValueError("已有合格证接收登记")
                    if batch_id in quarantine:
                        raise ValueError("已关联检疫批次")
                    if split:
                        if tasks or occupancies:
                            raise ValueError("已有关联进驻或占用记录")
                        undo_arrival(batch)
                    else:
                        canceled.update(_revert_receipt(batch, tasks, occupancies))
                else:
                    if (
                        is_direct_sampling(batch)
                        or (not split and (batch.get("receipts") or (as_int(batch.get("confirmedCardCount")) or 0) > 0))
                        or tasks
                        or occupancies
                    ):
                        raise ValueError("已有接收或关联业务记录，或该批次无需打印")
                    batch["status"] = "pending_print"
            except ValueError as exc:
                raise ValueError(f"批次 {name} 无法{label}，{exc}") from exc
            batch["updatedAt"] = updated_at
            batches.append(batch)

        deleted_tasks = [task for task in old_state["placementTasks"] if task["id"] in canceled]
        state = {
            **old_state,
            "intakeBatches": batches,
            "placementTasks": [task for task in old_state["placementTasks"] if task["id"] not in canceled],
        }
        validate_state_write_permission(actor, old_state, state)
        for batch in batches:
            upsert_intake_batch_repository(conn, batch)
        for task in deleted_tasks:
            delete_placement_task_repository(conn, task["id"])
        events = [
            audit_event(
                actor,
                f"intake_batch.{action}_reverted",
                "intake_batch",
                batch["id"],
                f"{actor['displayName']} {label}批次 {batch.get('batchNo') or batch['id']}",
                [],
                updated_at,
                originals[batch["id"]],
                batch,
            )
            for batch in batches
        ]
        events.extend(build_audit_events(actor, {"placementTasks": deleted_tasks}, {}, updated_at, limit=None))
        write_audit_events(conn, events)
        conn.commit()
    invalidate_data_cache("assembled_state")
    invalidate_data_cache_prefixes(
        "bootstrap_summary::",
        "billing_occupancies::",
        "intake_batches::",
        "placement_tasks::",
        "dashboard_overview::",
    )
    log_perf("intake_batch.revert_status", started_at, action=action, batches=len(batches))
    return {"items": batches, "updatedAt": updated_at, "auditLogs": merge_audit_logs([], events)}


def persist_intake_batches_mark_printed(body, actor, ports):
    started_at = time.perf_counter()
    batch_ids = intake_batch_action_ids(body)
    with connect_db() as conn:
        begin_write(conn)
        updated_at = datetime.now(UTC).isoformat()
        old_state = read_intake_context(conn, batch_ids)
        state = copy.deepcopy(old_state)
        batches_by_id = {batch.get("id"): batch for batch in state.get("intakeBatches", [])}
        missing_ids = [batch_id for batch_id in batch_ids if batch_id not in batches_by_id]
        if missing_ids:
            raise LookupError("待接收批次不存在")
        if "expectedVersions" in body or any(tracks_arrivals(item) for item in batches_by_id.values()):
            require_intake_batch_versions(
                batch_ids, batches_by_id, body.get("expectedVersions"), "笼卡已更新，请刷新后重新核对打印内容"
            )
        batches = [
            batches_by_id[batch_id]
            for batch_id in batch_ids
            if batches_by_id[batch_id].get("status") in ("draft", "pending_print")
            and batches_by_id[batch_id].get("intakePurpose", "housing") != "direct_sampling"
        ]
        for batch in batches:
            if tracks_arrivals(batch):
                check_arrival_scope(actor, batch, old_state["rooms"])
            batch["status"] = "printed"
            batch["updatedAt"] = updated_at
        validate_state_write_permission(actor, old_state, state)
        events = build_audit_events(actor, old_state, state, updated_at)
        for batch in batches:
            upsert_intake_batch_repository(conn, batch)
        write_audit_events(conn, events)
        conn.commit()
    invalidate_data_cache("assembled_state")
    invalidate_data_cache_prefixes(
        "bootstrap_summary::",
        "billing_occupancies::",
        "intake_batches::",
        "placement_tasks::",
        "dashboard_overview::",
    )
    log_perf("intake_batch.mark_printed", started_at, batches=len(batches))
    return {
        "items": batches,
        "updatedAt": updated_at,
        "auditLogs": merge_audit_logs([], events),
        "perf": ports.write_perf_summary(started_at, rows_changed=len(batches), batches=len(batches)),
    }


def intake_receipt_dates(body, batch_ids):
    if "actualReceiptDates" not in body:
        return None
    dates = body["actualReceiptDates"]
    if not isinstance(dates, dict) or set(dates) != set(batch_ids):
        raise ValueError("请提供所选批次的完整实际接收日期")
    for value in dates.values():
        try:
            if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
                raise ValueError("实际接收日期须为YYYY-MM-DD格式的有效日期")
        except ValueError as exc:
            raise ValueError("实际接收日期须为YYYY-MM-DD格式的有效日期") from exc
    return dates


def persist_intake_receipt_confirmations(body, actor, ports):
    started_at = time.perf_counter()
    batch_ids = intake_batch_action_ids(body)
    actual_dates = intake_receipt_dates(body, batch_ids)
    arrivals = body.get("arrivals", {})
    if not isinstance(arrivals, dict) or not set(arrivals).issubset(batch_ids):
        raise ValueError("实收到货信息与所选批次不符")
    if arrivals and (not actual_dates or "expectedVersions" not in body):
        raise ValueError("按只数接收须提供实际接收日期及批次版本")
    with connect_db() as conn:
        begin_write(conn)
        updated_at = datetime.now(UTC).isoformat()
        # Legacy whole-batch confirmations keep their bounded, dates-only read.
        old_state = (
            read_intake_context(conn, batch_ids)
            if arrivals
            else {"intakeBatches": read_intake_batches_for_write(conn, batch_ids)}
        )
        state = copy.deepcopy(old_state)
        batches_by_id = {batch.get("id"): batch for batch in state.get("intakeBatches", [])}
        missing_ids = [batch_id for batch_id in batch_ids if batch_id not in batches_by_id]
        if missing_ids:
            raise LookupError("待接收批次不存在")
        if "expectedVersions" in body:
            require_intake_batch_versions(
                batch_ids, batches_by_id, body["expectedVersions"], "所选批次已更新，请刷新列表后重新确认接收"
            )
        batches = [
            batches_by_id[batch_id]
            for batch_id in batch_ids
            if batches_by_id[batch_id].get("status") == "printed"
            and batches_by_id[batch_id].get("intakePurpose", "housing") != "direct_sampling"
            or (
                batches_by_id[batch_id].get("intakePurpose", "housing") == "direct_sampling"
                and batches_by_id[batch_id].get("status") == "pending_receipt"
            )
        ]
        if not set(arrivals).issubset(batch["id"] for batch in batches):
            raise ValueError("批次状态已变化，请刷新后核对本次到货")
        if any(tracks_arrivals(b) and b["id"] not in arrivals for b in batches):
            raise ValueError("分次接收请填写本次实收只数")
        # One reservation set per transaction, including the earlier cards of all selected batches.
        if arrivals:
            allocator = _card_allocator(conn, None)
        receipts = []
        for batch in batches:
            identity = batch["id"]
            if identity in arrivals:
                check_arrival_scope(actor, batch, old_state["rooms"])
                if any(intake_batch_activity(old_state, identity)) or has_husbandry_links(conn, identity):
                    raise ValueError("批次已有关联任务、占用或饲养记录，不能按只数分次接收")
                receipts.append(
                    record_arrival(batch, arrivals[identity], actual_dates[identity], actor, updated_at, allocator)
                )
                continue
            if actual_dates is not None:
                actual_date = actual_dates[batch["id"]]
                existing_receipts = batch.get("receipts") or []
                if not any(
                    isinstance(receipt, dict) and receipt.get("actualReceiptDate") == actual_date
                    for receipt in existing_receipts
                ):
                    # Bulk receipt records the date only; card counts and placement
                    # remain owned by the separate card-confirmation workflow.
                    receipt = {
                        "id": new_id("receipt"),
                        "actualReceiptDate": actual_date,
                        "confirmedBy": actor.get("displayName", ""),
                        "confirmedAt": updated_at,
                    }
                    batch["receipts"] = [*existing_receipts, receipt]
                    receipts.append(receipt)
            batch["status"] = "received"
            batch["updatedAt"] = updated_at
        if arrivals:
            validate_state_write_permission(actor, old_state, state)
        events = build_audit_events(
            actor, old_state, state, updated_at, limit=None if actual_dates is not None else 100
        )
        for batch in batches:
            upsert_intake_batch_repository(conn, batch)
        write_audit_events(conn, events)
        conn.commit()
    invalidate_data_cache("assembled_state")
    invalidate_data_cache_prefixes(
        "bootstrap_summary::",
        "billing_occupancies::",
        "intake_batches::",
        "placement_tasks::",
        "dashboard_overview::",
    )
    log_perf("intake_batch.confirm_many", started_at, batches=len(batches), tasks=0)
    return {
        "batches": batches,
        "receipts": receipts,
        "tasks": [],
        "updatedAt": updated_at,
        "auditLogs": merge_audit_logs([], events),
        "perf": ports.write_perf_summary(started_at, rows_changed=len(batches), batches=len(batches), tasks=0),
    }
