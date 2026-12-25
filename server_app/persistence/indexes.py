from server_app.repositories.application_index import APPLICATION_DDL
from server_app.repositories.billing_read_indexes import BILLING_READ_INDEXES
from server_app.repositories.intake_read_indexes import INTAKE_READ_INDEXES
from server_app.repositories.read_indexes import (
    PENDING_INDEX,
    STAFF_INDEX,
    STAFF_PENDING,
    STATISTICS_FIELDS_SQL,
    STATISTICS_INDEX,
)

from .inspection_schema import finding_list_order

FINDING_DEFAULT_ORDER_INDEX = "idx_animal_findings_default_order"

INDEX_STATEMENTS = (
    APPLICATION_DDL,
    *INTAKE_READ_INDEXES,
    f"CREATE INDEX IF NOT EXISTS {STAFF_INDEX} ON quantity_sheets(room_id) WHERE {STAFF_PENDING}",
    "CREATE INDEX IF NOT EXISTS idx_racks_room_id ON racks(room_id)",
    "CREATE INDEX IF NOT EXISTS idx_cage_slots_rack_id ON cage_slots(rack_id)",
    "CREATE INDEX IF NOT EXISTS idx_cage_slots_status ON cage_slots(status)",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_slot_id ON occupancies(slot_id)",
    # Assistant availability reads the structured status, which can differ from legacy JSON.
    "CREATE INDEX IF NOT EXISTS idx_occupancies_current_structured_slot ON occupancies(slot_id) WHERE status IN ('active','reserved')",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_current_slot ON occupancies(slot_id) WHERE json_extract(payload,'$.status') IN ('active','reserved')",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_current_payload_slot ON occupancies(json_extract(payload,'$.slotId')) WHERE json_extract(payload,'$.status') IN ('active','reserved')",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_room_id ON occupancies(room_id)",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_rack_id ON occupancies(rack_id)",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_iacuc ON occupancies(iacuc)",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_pi ON occupancies(pi)",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_status ON occupancies(status)",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_species ON occupancies(species)",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_billing_item ON occupancies(billing_item)",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_customer_type ON occupancies(customer_type)",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_start_end ON occupancies(start_date, end_date)",
    "CREATE INDEX IF NOT EXISTS idx_placement_tasks_room_id ON placement_tasks(target_room_id)",
    "CREATE INDEX IF NOT EXISTS idx_placement_tasks_status ON placement_tasks(status)",
    "CREATE INDEX IF NOT EXISTS idx_placement_tasks_move_in_date ON placement_tasks(planned_move_in_date)",
    "CREATE INDEX IF NOT EXISTS idx_placement_tasks_source_batch ON placement_tasks(source_batch_id)",
    "CREATE INDEX IF NOT EXISTS idx_placement_tasks_payload_source_batch ON placement_tasks(json_extract(payload,'$.sourceBatchId'))",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_payload_source_batch ON occupancies(json_extract(payload,'$.sourceBatchId'))",
    "CREATE INDEX IF NOT EXISTS idx_occupancies_payload_placement_task ON occupancies(json_extract(payload,'$.placementTaskId'))",
    "CREATE INDEX IF NOT EXISTS idx_experiment_applications_iacuc ON experiment_applications(iacuc)",
    "CREATE INDEX IF NOT EXISTS idx_experiment_applications_raw_iacuc ON experiment_applications(raw_iacuc)",
    "CREATE INDEX IF NOT EXISTS idx_experiment_applications_pi ON experiment_applications(pi)",
    "CREATE INDEX IF NOT EXISTS idx_quantity_sheets_month_updated ON quantity_sheets(month DESC, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_quantity_sheets_month_iacuc_updated ON quantity_sheets(month DESC, iacuc, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_quantity_sheets_iacuc_month ON quantity_sheets(iacuc, month DESC)",
    "CREATE INDEX IF NOT EXISTS idx_quantity_sheets_pi_month ON quantity_sheets(pi, month DESC)",
    "CREATE INDEX IF NOT EXISTS idx_quantity_sheets_room_month ON quantity_sheets(room_name, month DESC)",
    "CREATE INDEX IF NOT EXISTS idx_quantity_sheets_month_room ON quantity_sheets(month, room_name)",
    "CREATE INDEX IF NOT EXISTS idx_intake_batches_intake_date ON intake_batches(intake_date)",
    "CREATE INDEX IF NOT EXISTS idx_intake_batches_iacuc ON intake_batches(iacuc)",
    "CREATE INDEX IF NOT EXISTS idx_intake_batches_status_date ON intake_batches(status, intake_date DESC)",
    "CREATE INDEX IF NOT EXISTS idx_intake_batches_pi_date ON intake_batches(pi, intake_date DESC)",
    "CREATE INDEX IF NOT EXISTS idx_intake_batches_owner_date ON intake_batches(owner, intake_date DESC)",
    "CREATE INDEX IF NOT EXISTS idx_intake_batches_room_date ON intake_batches(room_name, intake_date DESC)",
    "CREATE INDEX IF NOT EXISTS idx_intake_batches_updated ON intake_batches(updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_intake_batches_default_order ON intake_batches "
    "((COALESCE(intake_date, '') != '') ASC, COALESCE(intake_date, '') DESC, updated_at DESC)",
    # A backwards scan also puts the implicit rowid tie-breaker in descending order.
    f"CREATE INDEX IF NOT EXISTS {PENDING_INDEX} ON intake_batches "
    "((COALESCE(intake_date, '') != '') DESC, COALESCE(intake_date, '') ASC, updated_at ASC) "
    "WHERE status != 'received'",
    f"CREATE INDEX IF NOT EXISTS {STATISTICS_INDEX} ON intake_batches(intake_date, {STATISTICS_FIELDS_SQL})",
    "CREATE INDEX IF NOT EXISTS idx_billing_statements_iacuc_month ON billing_statements(iacuc, month)",
    "CREATE INDEX IF NOT EXISTS idx_billing_statement_lines_statement_id ON billing_statement_lines(statement_id)",
    "CREATE INDEX IF NOT EXISTS idx_billing_candidate_snapshots_month ON billing_candidate_snapshots(month DESC)",
    "CREATE INDEX IF NOT EXISTS idx_billing_candidate_snapshots_pi ON billing_candidate_snapshots(pi COLLATE NOCASE)",
    "CREATE INDEX IF NOT EXISTS idx_billing_candidate_snapshots_amount ON billing_candidate_snapshots(total_amount DESC)",
    "CREATE INDEX IF NOT EXISTS idx_billing_candidate_snapshots_updated ON billing_candidate_snapshots(updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_billing_candidate_snapshots_source_stale ON billing_candidate_snapshots(source_type, is_stale)",
    "CREATE INDEX IF NOT EXISTS idx_billing_candidate_snapshots_source_month_pi ON billing_candidate_snapshots(source_type, month DESC, pi COLLATE NOCASE)",
    "CREATE INDEX IF NOT EXISTS idx_billing_candidate_snapshots_source_amount ON billing_candidate_snapshots(source_type, total_amount DESC, month DESC, pi COLLATE NOCASE)",
    "CREATE INDEX IF NOT EXISTS idx_billing_candidate_snapshot_iacucs_lookup ON billing_candidate_snapshot_iacucs(source_type, iacuc, month DESC, pi COLLATE NOCASE)",
    "CREATE INDEX IF NOT EXISTS idx_billing_workflows_month ON billing_workflows(month)",
    "CREATE INDEX IF NOT EXISTS idx_billing_workflows_feeding_scope ON billing_workflows(month, iacuc) WHERE source_type='pi_merged_quantity_sheet'",
    "CREATE INDEX IF NOT EXISTS idx_billing_workflows_technical_month ON billing_workflows(month) WHERE source_type='pi_merged_technical_service'",
    "CREATE INDEX IF NOT EXISTS idx_billing_workflows_technical_month_pi ON billing_workflows(month, CAST(CASE WHEN json_valid(payload) THEN json_extract(payload,'$.pi') END AS TEXT)) WHERE source_type='pi_merged_technical_service'",
    "CREATE INDEX IF NOT EXISTS idx_billing_workflows_status ON billing_workflows(workflow_status)",
    "CREATE INDEX IF NOT EXISTS idx_billing_versions_workflow_number ON billing_statement_versions(workflow_id, version_no)",
    *BILLING_READ_INDEXES,
    "CREATE INDEX IF NOT EXISTS idx_billing_version_lines_version_date ON billing_statement_version_lines(version_id, line_date)",
    "CREATE INDEX IF NOT EXISTS idx_billing_events_workflow_at ON billing_workflow_events(workflow_id, at)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_records_month ON reimbursement_records(month)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_records_pi ON reimbursement_records(pi)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_records_month_latest ON reimbursement_records(month DESC, latest_event_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_records_status_month_latest ON reimbursement_records(reimbursement_status, month DESC, latest_event_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_records_workflow_id ON reimbursement_records(workflow_id)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_obligations_month ON reimbursement_settlement_obligations(month DESC)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_obligations_pi ON reimbursement_settlement_obligations(source_pi COLLATE NOCASE)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_obligations_iacuc ON reimbursement_settlement_obligations(iacuc)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_obligations_workflow ON reimbursement_settlement_obligations(workflow_id, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_claims_owner ON reimbursement_claims(funding_owner COLLATE NOCASE)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_claims_status ON reimbursement_claims(status, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_funding_lines_claim ON reimbursement_claim_funding_lines(claim_id, sort_order)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_allocations_line ON reimbursement_allocations(funding_line_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_allocations_obligation ON reimbursement_allocations(obligation_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_reimbursement_attachments_claim ON reimbursement_claim_attachments(claim_id, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_project_sync_snapshots_imported_at ON project_sync_snapshots(imported_at)",
    "CREATE INDEX IF NOT EXISTS idx_audit_events_at ON audit_events(at)",
    "CREATE INDEX IF NOT EXISTS idx_audit_events_entity_actor ON audit_events(entity_type, entity_id, actor_user_id)",
    "CREATE INDEX IF NOT EXISTS idx_system_performance_snapshots_observed ON system_performance_snapshots(observed_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)",
    "CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)",
    "CREATE INDEX IF NOT EXISTS idx_catalog_nodes_module ON inspection_catalog_nodes(version, module_code, sort_order)",
    "CREATE INDEX IF NOT EXISTS idx_animal_inspections_room_updated ON animal_inspections(room_id, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_animal_inspections_updated_id ON animal_inspections(updated_at DESC, id DESC)",
    "CREATE INDEX IF NOT EXISTS idx_animal_inspections_status_updated ON animal_inspections(status, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_animal_inspections_created_by ON animal_inspections(created_by, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_animal_answers_inspection ON animal_inspection_answers(inspection_id, module_code)",
    "CREATE INDEX IF NOT EXISTS idx_animal_findings_room_status ON animal_inspection_findings(room_id, status, severity, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_animal_findings_recheck ON animal_inspection_findings(recheck_due_at, status)",
    f"CREATE INDEX IF NOT EXISTS {FINDING_DEFAULT_ORDER_INDEX} ON animal_inspection_findings ({finding_list_order(indexed=True)})",
    "CREATE INDEX IF NOT EXISTS idx_animal_attachments_finding ON animal_inspection_attachments(finding_id, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_animal_finding_events_finding_at ON animal_inspection_finding_events(finding_id, at)",
)

# Only non-unique indexes with equivalent leading columns are retired. Create
# their replacements first so old databases retain coverage throughout startup.
SUPERSEDED_INDEXES = (
    ("idx_quantity_sheets_month", "idx_quantity_sheets_month_room"),
    ("idx_quantity_sheets_iacuc", "idx_quantity_sheets_iacuc_month"),
    ("idx_quantity_sheets_pi", "idx_quantity_sheets_pi_month"),
    ("idx_intake_batches_status", "idx_intake_batches_status_date"),
    ("idx_reimbursement_records_status", "idx_reimbursement_records_status_month_latest"),
    ("idx_billing_versions_workflow_id", "idx_billing_versions_workflow_number"),
    ("idx_billing_version_lines_version_id", "idx_billing_version_lines_version_date"),
    ("idx_billing_events_workflow_id", "idx_billing_events_workflow_at"),
)


def create_performance_indexes(conn):
    for statement in INDEX_STATEMENTS:
        conn.execute(statement)
    for previous, replacement in SUPERSEDED_INDEXES:
        table = conn.execute("SELECT tbl_name FROM sqlite_master WHERE type='index' AND name=?", (previous,)).fetchone()
        if (
            table
            and conn.execute('SELECT "unique" FROM pragma_index_list(?) WHERE name=?', (table[0], previous)).fetchone()[
                0
            ]
        ):
            continue
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?", (replacement,)).fetchone():
            conn.execute(f'DROP INDEX IF EXISTS "{previous}"')
