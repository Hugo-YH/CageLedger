"""Billing workflow state transitions and version lifecycle."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .rules import unlock_status


@dataclass(frozen=True)
class WorkflowServicePorts:
    VERSION_STATUS_ACTIVE: str
    VERSION_STATUS_VOIDED: str
    WORKFLOW_STATUS_ARCHIVED: str
    WORKFLOW_STATUS_FINANCE: str
    WORKFLOW_STATUS_GENERATED: str
    WORKFLOW_STATUS_LOCKED: str
    WORKFLOW_STATUS_SENT: str
    WORKFLOW_STATUS_SIGNED: str
    as_float: Callable[..., Any]
    as_int: Callable[..., Any]
    billing_workflow_business_key: Callable[..., Any]
    build_version_payload: Callable[..., Any]
    build_workflow_event_payload: Callable[..., Any]
    build_workflow_payload: Callable[..., Any]
    clean_text: Callable[..., Any]
    enrich_statement_for_workflow: Callable[..., Any]
    get_billing_version: Callable[..., Any]
    get_billing_workflow: Callable[..., Any]
    get_billing_workflow_by_key: Callable[..., Any]
    insert_billing_version: Callable[..., Any]
    insert_billing_workflow: Callable[..., Any]
    insert_billing_workflow_event: Callable[..., Any]
    make_statement_document_number: Callable[..., Any]
    new_id: Callable[..., Any]
    normalize_workflow_source: Callable[..., Any]
    now_iso: Callable[..., Any]
    replace_version_lines: Callable[..., Any]
    update_billing_version: Callable[..., Any]
    update_billing_workflow: Callable[..., Any]
    workflow_scope_for_statement: Callable[..., Any]


def _reimbursement_required(statement, deps):
    try:
        return (deps.as_float(statement.get("totalAmount")) or 0) > 0
    except (TypeError, ValueError):
        return False


def _normalize_reimbursement_forms(entries, deps):
    forms = []
    for entry in entries or []:
        form_no = deps.clean_text(entry.get("formNo", ""))
        if "*" in form_no:
            raise ValueError("请替换报销单号中的 *")
        amount = max(deps.as_float(entry.get("amount")) or 0, 0)
        funding_book_no = deps.clean_text(entry.get("fundingBookNo", ""))
        if form_no:
            forms.append({"formNo": form_no, "amount": amount, "fundingBookNo": funding_book_no})
    return forms


def save_billing_statement_workflow(conn, statement, lines, actor, note, deps):
    source_type = deps.normalize_workflow_source(statement.get("sourceType", ""))
    scope_type, scope_key = deps.workflow_scope_for_statement(statement)
    business_key = deps.billing_workflow_business_key(scope_type, scope_key, statement.get("month", ""), source_type)
    existing = deps.get_billing_workflow_by_key(conn, business_key)
    generated_at = statement.get("generatedAt") or deps.now_iso()
    default_note = note or "生成饲养费结算单"
    events = []

    if not existing:
        workflow_id = deps.new_id("bwf")
        version_id = deps.new_id("stmt")
        version_no = 1
        lines = [{**line, "statementId": version_id} for line in lines]
        document_number = deps.make_statement_document_number(statement, version_no)
        statement = deps.enrich_statement_for_workflow(
            statement,
            workflow_id=workflow_id,
            version_id=version_id,
            version_no=version_no,
            version_status=deps.VERSION_STATUS_ACTIVE,
            workflow_status=deps.WORKFLOW_STATUS_GENERATED,
            document_number=document_number,
        )
        version_payload = deps.build_version_payload(
            statement,
            workflow_id,
            version_no,
            deps.VERSION_STATUS_ACTIVE,
            deps.WORKFLOW_STATUS_GENERATED,
            generated_at,
            "",
            "",
            "",
        )
        workflow_payload = deps.build_workflow_payload(
            workflow_id,
            statement.get("iacuc", ""),
            statement.get("month", ""),
            source_type,
            deps.WORKFLOW_STATUS_GENERATED,
            version_payload,
            generated_at,
        )
        deps.insert_billing_workflow(conn, workflow_payload)
        deps.insert_billing_version(conn, version_payload)
        deps.replace_version_lines(conn, version_id, lines)
        event = deps.build_workflow_event_payload(
            deps.new_id("wevt"),
            workflow_id,
            version_id,
            "statement_generated",
            "",
            deps.WORKFLOW_STATUS_GENERATED,
            actor,
            generated_at,
            "manual",
            default_note,
        )
        deps.insert_billing_workflow_event(conn, event)
        events.append(event)
        return workflow_payload, version_payload, statement, lines, events

    workflow_id = existing["id"]
    current_version_id = existing.get("currentVersionId")
    current_version = {}
    if current_version_id:
        current_version = deps.get_billing_version(conn, current_version_id, workflow_id=workflow_id, active_only=True)
        if not current_version:
            raise LookupError("当前有效结算单不存在")
    current_workflow_status = existing.get("workflowStatus", deps.WORKFLOW_STATUS_GENERATED)

    if current_workflow_status == deps.WORKFLOW_STATUS_GENERATED and current_version_id:
        version_id = current_version_id
        version_no = int(current_version.get("versionNo") or existing.get("currentVersionNo") or 1)
        lines = [{**line, "statementId": version_id} for line in lines]
        document_number = current_version.get("documentNumber") or deps.make_statement_document_number(
            statement, version_no
        )
        statement = deps.enrich_statement_for_workflow(
            statement,
            workflow_id=workflow_id,
            version_id=version_id,
            version_no=version_no,
            version_status=deps.VERSION_STATUS_ACTIVE,
            workflow_status=deps.WORKFLOW_STATUS_GENERATED,
            document_number=document_number,
        )
        version_payload = deps.build_version_payload(
            statement,
            workflow_id,
            version_no,
            deps.VERSION_STATUS_ACTIVE,
            deps.WORKFLOW_STATUS_GENERATED,
            generated_at,
            "",
            "",
            "",
        )
        deps.update_billing_version(conn, version_payload)
        deps.replace_version_lines(conn, version_id, lines)
        workflow_payload = deps.build_workflow_payload(
            workflow_id,
            statement.get("iacuc", ""),
            statement.get("month", ""),
            source_type,
            deps.WORKFLOW_STATUS_GENERATED,
            version_payload,
            generated_at,
        )
        deps.update_billing_workflow(conn, workflow_payload)
        event = deps.build_workflow_event_payload(
            deps.new_id("wevt"),
            workflow_id,
            version_id,
            "statement_generated",
            deps.WORKFLOW_STATUS_GENERATED,
            deps.WORKFLOW_STATUS_GENERATED,
            actor,
            generated_at,
            "manual",
            default_note,
        )
        deps.insert_billing_workflow_event(conn, event)
        events.append(event)
        return workflow_payload, version_payload, statement, lines, events

    void_at = generated_at
    if current_version_id:
        previous = current_version
        previous_statement = dict(previous.get("statement") or {})
        previous_statement["workflowStatus"] = current_workflow_status
        previous_payload = deps.build_version_payload(
            previous_statement,
            workflow_id,
            int(previous.get("versionNo") or existing.get("currentVersionNo") or 1),
            deps.VERSION_STATUS_VOIDED,
            current_workflow_status,
            previous.get("generatedAt") or generated_at,
            void_at,
            actor.get("displayName", ""),
            note or "根据更正数据生成修订版",
        )
        deps.update_billing_version(conn, previous_payload)
        void_event = deps.build_workflow_event_payload(
            deps.new_id("wevt"),
            workflow_id,
            current_version_id,
            "statement_voided",
            current_workflow_status,
            current_workflow_status,
            actor,
            void_at,
            "manual",
            note or "旧版本作废，生成修订版",
        )
        deps.insert_billing_workflow_event(conn, void_event)
        events.append(void_event)

    version_no = int(existing.get("currentVersionNo") or 0) + 1
    version_id = deps.new_id("stmt")
    lines = [{**line, "statementId": version_id} for line in lines]
    document_number = deps.make_statement_document_number(statement, version_no)
    statement = deps.enrich_statement_for_workflow(
        statement,
        workflow_id=workflow_id,
        version_id=version_id,
        version_no=version_no,
        version_status=deps.VERSION_STATUS_ACTIVE,
        workflow_status=deps.WORKFLOW_STATUS_GENERATED,
        document_number=document_number,
    )
    version_payload = deps.build_version_payload(
        statement,
        workflow_id,
        version_no,
        deps.VERSION_STATUS_ACTIVE,
        deps.WORKFLOW_STATUS_GENERATED,
        generated_at,
        "",
        "",
        "",
    )
    deps.insert_billing_version(conn, version_payload)
    deps.replace_version_lines(conn, version_id, lines)
    workflow_payload = deps.build_workflow_payload(
        workflow_id,
        statement.get("iacuc", ""),
        statement.get("month", ""),
        source_type,
        deps.WORKFLOW_STATUS_GENERATED,
        version_payload,
        generated_at,
    )
    deps.update_billing_workflow(conn, workflow_payload)
    revise_event = deps.build_workflow_event_payload(
        deps.new_id("wevt"),
        workflow_id,
        version_id,
        "statement_revised",
        current_workflow_status,
        deps.WORKFLOW_STATUS_GENERATED,
        actor,
        generated_at,
        "manual",
        note or "基于当前有效版本生成修订版",
    )
    deps.insert_billing_workflow_event(conn, revise_event)
    events.append(revise_event)
    return workflow_payload, version_payload, statement, lines, events


def update_workflow_status(conn, workflow_id, next_status, actor, note, deps, registration=None):
    workflow = deps.get_billing_workflow(conn, workflow_id)
    if not workflow:
        raise LookupError("结算流程不存在")
    current_status = workflow.get("workflowStatus", deps.WORKFLOW_STATUS_GENERATED)
    version = deps.get_billing_version(
        conn, workflow.get("currentVersionId", ""), workflow_id=workflow_id, active_only=True
    )
    if not version:
        raise LookupError("当前有效结算单不存在")
    statement = dict(version.get("statement") or {})
    restore_status = unlock_status(statement)
    allowed_transitions = {
        (deps.WORKFLOW_STATUS_GENERATED, deps.WORKFLOW_STATUS_SENT),
        (deps.WORKFLOW_STATUS_SENT, deps.WORKFLOW_STATUS_ARCHIVED),
        (deps.WORKFLOW_STATUS_SENT, deps.WORKFLOW_STATUS_GENERATED),
        (deps.WORKFLOW_STATUS_SENT, deps.WORKFLOW_STATUS_LOCKED),
        (deps.WORKFLOW_STATUS_ARCHIVED, deps.WORKFLOW_STATUS_SENT),
        (deps.WORKFLOW_STATUS_ARCHIVED, deps.WORKFLOW_STATUS_LOCKED),
    }
    if current_status == deps.WORKFLOW_STATUS_LOCKED and next_status == restore_status:
        allowed_transitions.add((current_status, next_status))
    if (current_status, next_status) not in allowed_transitions:
        if current_status == deps.WORKFLOW_STATUS_LOCKED:
            raise ValueError("该流程已归档，请先解锁再操作")
        if current_status in (deps.WORKFLOW_STATUS_SIGNED, deps.WORKFLOW_STATUS_FINANCE):
            raise ValueError("该历史流程已结束，仅可查看")
        raise ValueError("当前流程状态不允许执行该操作")
    if (current_status, next_status) in {
        (deps.WORKFLOW_STATUS_SENT, deps.WORKFLOW_STATUS_GENERATED),
        (deps.WORKFLOW_STATUS_ARCHIVED, deps.WORKFLOW_STATUS_SENT),
    } and not deps.clean_text(note):
        raise ValueError("撤回结算流程时请填写撤回原因")

    at = deps.now_iso()
    statement["workflowStatus"] = next_status
    if next_status == deps.WORKFLOW_STATUS_SENT:
        if current_status == deps.WORKFLOW_STATUS_LOCKED:
            statement["unlockedAt"] = at
            statement["unlockedBy"] = {
                "id": actor.get("id", ""),
                "username": actor.get("username", ""),
                "displayName": actor.get("displayName", ""),
            }
        elif current_status != deps.WORKFLOW_STATUS_ARCHIVED:
            statement["sentAt"] = at
            statement["sentBy"] = {
                "id": actor.get("id", ""),
                "username": actor.get("username", ""),
                "displayName": actor.get("displayName", ""),
            }
        if current_status == deps.WORKFLOW_STATUS_ARCHIVED:
            statement["revertedAt"] = at
            statement["revertedBy"] = {
                "id": actor.get("id", ""),
                "username": actor.get("username", ""),
                "displayName": actor.get("displayName", ""),
            }
    elif next_status == deps.WORKFLOW_STATUS_GENERATED and current_status == deps.WORKFLOW_STATUS_SENT:
        statement["revertedAt"] = at
        statement["revertedBy"] = {
            "id": actor.get("id", ""),
            "username": actor.get("username", ""),
            "displayName": actor.get("displayName", ""),
        }
    elif next_status == deps.WORKFLOW_STATUS_ARCHIVED:
        if current_status == deps.WORKFLOW_STATUS_LOCKED:
            # 解锁：保留单据登记信息，并恢复由结算单交回状态决定的流程阶段。
            statement["unlockedAt"] = at
            statement["unlockedBy"] = {
                "id": actor.get("id", ""),
                "username": actor.get("username", ""),
                "displayName": actor.get("displayName", ""),
            }
        else:
            statement["signedReturnedAt"] = at
            statement["archivedAt"] = at
            statement.pop("unlockedAt", None)
            statement.pop("unlockedBy", None)
            registration = registration or {}
            technical_service = statement.get("sourceType") == "pi_merged_technical_service"
            label = "技术服务费结算单" if technical_service else "饲养费结算单"
            if not registration.get("signedStatementReturned"):
                raise ValueError(f"交回登记时请确认已交回{label}")
            reimbursement_forms = _normalize_reimbursement_forms(registration.get("reimbursementForms"), deps)
            reimbursement_required = _reimbursement_required(statement, deps)
            if not reimbursement_required and (registration.get("reimbursementFormReturned") or reimbursement_forms):
                raise ValueError("结算金额为 0，无需交回报销单")
            statement["signedStatementReturned"] = bool(registration.get("signedStatementReturned"))
            statement["signedStatementNote"] = deps.clean_text(registration.get("signedStatementNote", ""))
            statement["reimbursementRequired"] = reimbursement_required
            statement["reimbursementFormReturned"] = reimbursement_required and bool(
                registration.get("reimbursementFormReturned")
            )
            if statement["reimbursementFormReturned"] and not reimbursement_forms:
                raise ValueError("交回报销单时必须填写报销单号和金额")
            attachments = list(registration.get("attachments") or [])
            require_attachments = registration.get("requireReturnAttachments", False)
            if not isinstance(require_attachments, bool):
                raise ValueError("交回附件必传标志必须为布尔值")
            if technical_service and require_attachments and not any(a["kind"] == "settlement" for a in attachments):
                raise ValueError(f"请上传{label}扫描件")
            statement["reimbursementForms"] = reimbursement_forms
            statement["reimbursementFormNote"] = (
                deps.clean_text(registration.get("reimbursementFormNote", ""))
                if statement["reimbursementFormReturned"]
                else ""
            )
            statement["reimbursementFormNos"] = [entry["formNo"] for entry in reimbursement_forms]
            statement["receivedAmount"] = sum(entry["amount"] for entry in reimbursement_forms)
            statement["attachments"] = attachments
            statement["registeredBy"] = {
                "id": actor.get("id", ""),
                "username": actor.get("username", ""),
                "displayName": actor.get("displayName", ""),
            }
            statement["registeredAt"] = at
    elif next_status == deps.WORKFLOW_STATUS_LOCKED:
        statement["lockedFromStatus"] = current_status
        statement["lockedAt"] = at
        statement["lockedBy"] = {
            "id": actor.get("id", ""),
            "username": actor.get("username", ""),
            "displayName": actor.get("displayName", ""),
        }
    updated_version = deps.build_version_payload(
        statement,
        workflow_id,
        version.get("versionNo", 1),
        version.get("versionStatus", deps.VERSION_STATUS_ACTIVE),
        next_status,
        version.get("generatedAt", at),
        version.get("voidedAt", ""),
        version.get("voidedBy", ""),
        version.get("voidReason", ""),
    )
    deps.update_billing_version(conn, updated_version)
    updated_workflow = deps.build_workflow_payload(
        workflow_id,
        workflow.get("iacuc", ""),
        workflow.get("month", ""),
        workflow.get("sourceType", ""),
        next_status,
        updated_version,
        at,
    )
    deps.update_billing_workflow(conn, updated_workflow)
    if next_status == deps.WORKFLOW_STATUS_SENT and current_status == deps.WORKFLOW_STATUS_ARCHIVED:
        event_type = "statement_archived_reverted"
    elif next_status == deps.WORKFLOW_STATUS_GENERATED and current_status == deps.WORKFLOW_STATUS_SENT:
        event_type = "statement_sent_reverted"
    elif current_status == deps.WORKFLOW_STATUS_LOCKED and next_status in {
        deps.WORKFLOW_STATUS_SENT,
        deps.WORKFLOW_STATUS_ARCHIVED,
    }:
        event_type = "statement_unlocked"
    else:
        event_type = {
            deps.WORKFLOW_STATUS_SENT: "statement_sent",
            deps.WORKFLOW_STATUS_ARCHIVED: "statement_registered_archived",
            deps.WORKFLOW_STATUS_LOCKED: "statement_locked",
        }[next_status]
    event = deps.build_workflow_event_payload(
        deps.new_id("wevt"),
        workflow_id,
        updated_version["id"],
        event_type,
        current_status,
        next_status,
        actor,
        at,
        "manual",
        note,
    )
    if event_type == "statement_registered_archived":
        event["signedStatementNote"] = statement.get("signedStatementNote", "")
        event["reimbursementFormNote"] = statement.get("reimbursementFormNote", "")
    deps.insert_billing_workflow_event(conn, event)
    return updated_workflow, updated_version, event


def record_archived_reimbursement(conn, workflow_id, reimbursement_forms, actor, note, deps, *, attachments):
    workflow = deps.get_billing_workflow(conn, workflow_id)
    if not workflow:
        raise LookupError("结算流程不存在")
    current_status = workflow.get("workflowStatus", "")
    if current_status not in (
        deps.WORKFLOW_STATUS_ARCHIVED,
        deps.WORKFLOW_STATUS_LOCKED,
    ):
        raise ValueError("仅已登记或已归档流程可以补录报销单")
    version = deps.get_billing_version(
        conn, workflow.get("currentVersionId", ""), workflow_id=workflow_id, active_only=True
    )
    if not version:
        raise LookupError("当前有效结算单不存在")
    statement = dict(version.get("statement") or {})
    if not _reimbursement_required(statement, deps):
        raise ValueError("结算金额为 0，无需交回报销单")
    forms = _normalize_reimbursement_forms(reimbursement_forms, deps)
    if not forms:
        raise ValueError("请填写报销单号和金额")
    merged_forms = list(statement.get("reimbursementForms") or []) + forms
    at = deps.now_iso()
    statement["workflowStatus"] = current_status
    statement["reimbursementForms"] = merged_forms
    statement["reimbursementFormNos"] = [entry["formNo"] for entry in merged_forms]
    statement["reimbursementFormReturned"] = True
    statement["reimbursementRequired"] = True
    statement["receivedAmount"] = sum(entry["amount"] for entry in merged_forms)
    # A permitted late claim on a locked statement must not change its scans.
    if current_status != deps.WORKFLOW_STATUS_LOCKED:
        registered = list(statement.get("attachments") or [])
        registered_ids = {item["id"] for item in registered}
        statement["attachments"] = registered + [
            item for item in attachments if item["kind"] == "reimbursement" and item["id"] not in registered_ids
        ]
    statement["reimbursementRecordedAt"] = at
    statement["reimbursementRecordedBy"] = {
        "id": actor.get("id", ""),
        "username": actor.get("username", ""),
        "displayName": actor.get("displayName", ""),
    }
    updated_version = deps.build_version_payload(
        statement,
        workflow_id,
        version.get("versionNo", 1),
        version.get("versionStatus", deps.VERSION_STATUS_ACTIVE),
        current_status,
        version.get("generatedAt", at),
        version.get("voidedAt", ""),
        version.get("voidedBy", ""),
        version.get("voidReason", ""),
    )
    deps.update_billing_version(conn, updated_version)
    updated_workflow = deps.build_workflow_payload(
        workflow_id,
        workflow.get("iacuc", ""),
        workflow.get("month", ""),
        workflow.get("sourceType", ""),
        current_status,
        updated_version,
        at,
    )
    deps.update_billing_workflow(conn, updated_workflow)
    event = deps.build_workflow_event_payload(
        deps.new_id("wevt"),
        workflow_id,
        updated_version["id"],
        "statement_reimbursement_recorded",
        current_status,
        current_status,
        actor,
        at,
        "manual",
        note or "补录报销单",
    )
    deps.insert_billing_workflow_event(conn, event)
    return updated_workflow, updated_version, event
