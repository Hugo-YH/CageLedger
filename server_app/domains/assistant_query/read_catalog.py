"""Apply a room administrator's read scope to every query projection."""

from dataclasses import replace

_SHARED_DATASETS = {
    # These business directories and operational records have shared authenticated reads.
    "iacuc_projects",
    "researchers",
    "intake_batches",
    "intake_identifiers",
    "cage_cards",
    "intake_receipts",
    "receptions",
    "reception_registrations",
    "reception_registration_lines",
    "reception_certificates",
    "quarantine_batches",
    "quarantine_sources",
    "quarantine_tests",
    "quarantine_reports",
    "quarantine_attachments",
    "technical_service_sheets",
    "technical_service_rows",
    "technical_service_catalog",
    "feedback",
    "feedback_comments",
    "feedback_attachments",
    "feedback_encounters",
    "system_features",
}
_BILLING_DATASETS = {
    "feeding_fee_monthly",
    "billing_workflows",
    "billing_statement_versions",
    "billing_statement_sources",
    "billing_workflow_events",
    "billing_workflow_attachments",
    "billing_reimbursement_forms",
    "legacy_billing_statements",
    "legacy_billing_statement_lines",
    "legacy_reimbursement_records",
    "legacy_reimbursement_obligations",
}

# Inspection reads allow the creator or a manager of the stored room.
_INSPECTIONS = (
    "SELECT id FROM animal_inspections WHERE assistant_room_allowed(room_id) OR created_by = assistant_account_id()"
)
_FINDINGS = f"SELECT id FROM animal_inspection_findings WHERE inspection_id IN ({_INSPECTIONS})"
_CLAIMS = "SELECT id FROM reimbursement_claims WHERE created_by = assistant_account_id()"
_FUNDING = f"SELECT id FROM reimbursement_claim_funding_lines WHERE claim_id IN ({_CLAIMS})"
_PUBLISHED_CATALOG = "status IN ('active', 'history')"
_SCOPED_DATASETS = {
    "rooms": "assistant_room_allowed(id)",
    **{
        name: 'assistant_room_allowed("roomId")'
        for name in ("racks", "slots", "occupancies", "placement_tasks", "room_rack_layouts", "quantity_sheets")
    },
    "quantity_rows": '"sheetId" IN (SELECT id FROM quantity_sheets WHERE assistant_room_allowed(room_id))',
    "inspections": f"id IN ({_INSPECTIONS})",
    "inspection_answers": f'"inspectionId" IN ({_INSPECTIONS})',
    "inspection_findings": f"id IN ({_FINDINGS})",
    "inspection_finding_events": f'"findingId" IN ({_FINDINGS})',
    "inspection_attachments": f'"inspectionId" IN ({_INSPECTIONS})',
    "inspection_catalog_versions": _PUBLISHED_CATALOG,
    "inspection_catalog_nodes": f"version IN (SELECT version FROM inspection_catalog_versions WHERE {_PUBLISHED_CATALOG})",
    "legacy_reimbursement_claims": f"id IN ({_CLAIMS})",
    "legacy_reimbursement_funding_lines": f'"claimId" IN ({_CLAIMS})',
    "legacy_reimbursement_allocations": f'"fundingLineId" IN ({_FUNDING})',
    "legacy_reimbursement_attachments": f'"claimId" IN ({_CLAIMS})',
}


def bind_read_access(conn, access):
    if access.restricted:
        conn.create_function("assistant_account_id", 0, lambda: access.account_id, deterministic=True)
        rooms = access.room_ids
        conn.create_function("assistant_room_allowed", 1, lambda room: int(room in rooms), deterministic=True)


def visible_catalog(datasets, access):
    if not access.restricted:
        return datasets
    visible = _SHARED_DATASETS | _SCOPED_DATASETS.keys()
    if access.billing_allowed:
        visible |= _BILLING_DATASETS
    catalog = {}
    for name, spec in datasets.items():
        if name not in visible:
            continue
        scope = _SCOPED_DATASETS.get(name)
        source = f"SELECT * FROM ({spec.source}) WHERE {scope}" if scope else spec.source
        relations = {key: relation for key, relation in spec.relations.items() if relation.dataset in visible}
        catalog[name] = replace(spec, source=source, relations=relations)
    return catalog
