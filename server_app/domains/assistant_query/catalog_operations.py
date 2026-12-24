"""Facility, reception, quarantine and inspection query datasets."""

from .catalog_projection import link as _link
from .catalog_projection import project as _project
from .model import Dataset, Relation


def _verified_quantity(expr, type_expr):
    return (
        f"CASE WHEN r.source_batch_version = b.updated_at AND b.updated_at != '' "
        f"AND {type_expr} = 'integer' AND {expr} >= 0 THEN {expr} END",
        "当前版本核实只数",
        "integer",
    )


# Match complete registration lines to one actual receipt, never the batch's
# header quantity. A legacy line without a receipt key belongs only to a batch
# with one receipt. JSON iterators are guarded against malformed scalar entries.
_RECEIPT_QUANTITY = """
CASE WHEN json_type(reg.payload,'$.lines')='array' THEN (
    WITH receipts AS (
        SELECT value ->> '$.id' AS rid FROM json_each(b.payload,'$.receipts') WHERE type='object'
    ), lines AS (
        SELECT type, CASE WHEN type='object' THEN value ELSE '{}' END AS body FROM json_each(reg.payload,'$.lines')
    ), parts AS (
        SELECT type, body ->> '$.id' AS lid, body ->> '$.receiptId' AS rid,
               CASE WHEN json_type(body,'$.quantity')='integer' AND body ->> '$.quantity'>=0
               THEN body ->> '$.quantity' END AS quantity FROM lines
    )
    SELECT CASE WHEN (SELECT COUNT(*) FROM receipts WHERE rid=r.value ->> '$.id')=1
        AND NOT EXISTS (SELECT 1 FROM parts WHERE type!='object' OR (lid IS NOT NULL AND typeof(lid)!='text')
                        OR (COALESCE(rid,'')='' AND (SELECT COUNT(*) FROM receipts)!=1)
                        OR (COALESCE(rid,'')!='' AND rid NOT IN (SELECT rid FROM receipts WHERE rid IS NOT NULL)))
        AND NOT EXISTS (SELECT 1 FROM parts WHERE lid IS NOT NULL GROUP BY lid HAVING COUNT(*)>1)
        AND COUNT(*)>0 AND COUNT(quantity)=COUNT(*) THEN SUM(quantity) END
    FROM parts WHERE rid=r.value ->> '$.id' OR COALESCE(rid,'')=''
) END
"""


OPERATIONS_DATASETS: dict[str, Dataset] = {
    "rooms": _project(
        "饲养间",
        "每行一个饲养间",
        "rooms",
        {
            "id": ("id", "饲养间 ID"),
            "name": ("name", "饲养间名称"),
            "facility": (
                "CASE NULLIF(trim(json_extract(payload, '$.facility')), '') WHEN 'island' THEN 'bioisland' "
                "ELSE COALESCE(NULLIF(trim(json_extract(payload, '$.facility')), ''), 'zhujiang') END",
                "设施",
            ),
            "area": ("area", "区域"),
        },
        relations={"racks": _link("racks", "id", "roomId", many=True)},
        target=("cages", {"roomId": "id"}),
    ),
    "racks": _project(
        "笼架",
        "每行一个笼架",
        "racks",
        {
            "id": ("id", "笼架 ID"),
            "name": ("name", "笼架名称"),
            "roomId": ("room_id", "饲养间 ID"),
            "rows": ("rows", "行数", "integer"),
            "columns": ("cols", "列数", "integer"),
            "number": ("index_no", "笼架序号", "integer"),
        },
        relations={"room": _link("rooms", "roomId"), "slots": _link("slots", "id", "rackId", many=True)},
        target=("cages", {"roomId": "roomId", "rackId": "id"}),
    ),
    "slots": _project(
        "笼位",
        "每行一个笼位",
        "cage_slots s JOIN racks r ON r.id = s.rack_id",
        {
            "id": ("s.id", "笼位 ID"),
            "rackId": ("s.rack_id", "笼架 ID"),
            "roomId": ("r.room_id", "饲养间 ID"),
            "code": ("s.code", "笼位编号"),
            "status": ("s.status", "当前笼位状态"),
            "available": (
                "COALESCE(s.status = 'empty', 0) AND NOT EXISTS (SELECT 1 FROM occupancies o WHERE o.slot_id = s.id AND o.status IN ('active', 'reserved'))",
                "当前可用空位",
                "boolean",
            ),
            "row": ("s.row_no", "行号", "integer"),
            "column": ("s.col_no", "列号", "integer"),
        },
        relations={
            "room": _link("rooms", "roomId"),
            "rack": _link("racks", "rackId"),
            "occupancies": _link("occupancies", "id", "slotId", many=True),
        },
        target=("cages", {"roomId": "roomId", "rackId": "rackId", "slotId": "id"}),
        description="状态取当前笼位台账。查询历史占用或在养动物时使用占用记录，并明确状态与时间。",
    ),
    "occupancies": _project(
        "占用记录",
        "每行一条笼位占用或历史记录",
        "occupancies o LEFT JOIN cage_slots s ON s.id = o.slot_id LEFT JOIN racks r ON r.id = s.rack_id",
        {
            "id": ("o.id", "占用 ID"),
            "slotId": ("o.slot_id", "笼位 ID"),
            "rackId": ("COALESCE(NULLIF(o.rack_id, ''), s.rack_id)", "笼架 ID"),
            "roomId": ("COALESCE(NULLIF(o.room_id, ''), r.room_id)", "饲养间 ID"),
            "cageCode": ("o.cage_code", "笼号"),
            "status": ("o.status", "占用状态"),
            "iacuc": ("o.iacuc", "伦理编号"),
            "project": ("o.project", "项目名称"),
            "pi": ("o.pi", "项目负责人", "people"),
            "owner": ("o.owner", "实验负责人", "people"),
            "species": ("o.species", "动物种类"),
            "speciesCode": ("assistant_animal_species(o.species)", "标准物种代码"),
            "strain": ("NULLIF(json_extract(o.payload, '$.strainStandard'), '')", "占用登记品系"),
            "animalCount": ("NULLIF(json_extract(o.payload, '$.animalCount'), '')", "动物只数", "integer"),
            "startDate": ("o.start_date", "入驻日期", "date"),
            "endDate": ("o.end_date", "结束日期", "date"),
            "endReason": ("o.end_reason", "结束原因"),
            "placementTaskId": ("json_extract(o.payload, '$.placementTaskId')", "进驻任务 ID"),
            "animalRecordId": ("json_extract(o.payload, '$.qrId')", "笼卡 Animal Record ID"),
        },
        relations={
            "room": _link("rooms", "roomId"),
            "rack": _link("racks", "rackId"),
            "slot": _link("slots", "slotId"),
            "placementTask": _link("placement_tasks", "placementTaskId"),
        },
        target=("cages", {"roomId": "roomId", "rackId": "rackId", "slotId": "slotId"}),
        description="包含现有与历史占用。当前在养使用 active，预留为 reserved。未录入的只数保留空值。",
    ),
    "placement_tasks": _project(
        "进驻任务",
        "每行一个进驻任务",
        "placement_tasks",
        {
            "id": ("id", "进驻任务 ID"),
            "batchId": ("source_batch_id", "预约批次 ID"),
            "receiptId": ("source_receipt_id", "接收明细 ID"),
            "roomId": ("target_room_id", "目标饲养间 ID"),
            "status": ("status", "进驻任务状态"),
            "occupancyId": ("reserved_occupancy_id", "预留占用 ID"),
            "plannedMoveInDate": ("planned_move_in_date", "计划入驻日期", "date"),
            "actualMoveInDate": ("actual_move_in_date", "实际入驻日期", "date"),
            "iacuc": ("json_extract(payload, '$.iacuc')", "伦理编号"),
            "pi": ("json_extract(payload, '$.pi')", "项目负责人", "people"),
            "animalCount": ("json_extract(payload, '$.animalCount')", "动物只数", "integer"),
            "cardSequence": ("json_extract(payload, '$.cardSequence')", "批次内笼卡顺序", "integer"),
            "animalRecordId": ("json_extract(payload, '$.qrId')", "笼卡 Animal Record ID"),
        },
        relations={
            "room": _link("rooms", "roomId"),
            "batch": _link("intake_batches", "batchId"),
            "receipt": Relation("intake_receipts", ("batchId", "receiptId"), ("batchId", "id")),
            "card": Relation("cage_cards", ("batchId", "cardSequence"), ("batchId", "sequence")),
            "occupancy": _link("occupancies", "occupancyId"),
        },
        target=("cages", {"roomId": "roomId", "taskId": "id"}),
        description="待进驻列表包含 pending 和 reserved。批量接收或直接取材可能没有进驻任务。",
    ),
    "room_rack_layouts": _project(
        "笼架布局",
        "每行一间已保存布局的饲养间",
        "room_rack_layouts",
        {"roomId": ("room_id", "饲养间 ID"), "updatedAt": ("updated_at", "更新时间")},
        key=("roomId",),
        relations={"room": _link("rooms", "roomId")},
        target=("cages", {"roomId": "roomId"}),
    ),
    "intake_batches": _project(
        "预约批次",
        "每行一个预约或接收批次",
        "intake_batches",
        {
            "id": ("id", "预约批次 ID"),
            "batchNo": ("batch_no", "批次编号"),
            "iacuc": ("iacuc", "伦理编号"),
            "pi": ("pi", "项目负责人", "people"),
            "owner": ("owner", "实验负责人", "people"),
            "supplier": ("supplier", "供应商"),
            "roomName": ("room_name", "预约饲养间名称"),
            "intakeDate": ("intake_date", "预约接收日期", "date"),
            "status": ("status", "批次状态"),
            "quantity": ("quantity", "预约动物只数", "integer"),
            "receivedQuantity": ("json_extract(payload, '$.receivedQuantity')", "分次累计实收只数", "integer"),
            "remainingQuantity": ("json_extract(payload, '$.remainingQuantity')", "分次待收只数", "integer"),
            "cardCount": ("card_count", "笼卡数", "integer"),
            "species": ("json_extract(payload, '$.species')", "动物种类"),
            "strain": ("json_extract(payload, '$.strainStandard')", "标准品系"),
            "intakePurpose": ("json_extract(payload, '$.intakePurpose')", "接收用途"),
        },
        relations={
            "receipts": _link("intake_receipts", "id", "batchId", many=True),
            "cards": _link("cage_cards", "id", "batchId", many=True),
            "registration": _link("reception_registrations", "id", "batchId"),
            "quarantineSources": _link("quarantine_sources", "id", "batchId", many=True),
            "placementTasks": _link("placement_tasks", "id", "batchId", many=True),
        },
        target=("intake-batches", {"batchId": "id"}),
    ),
    "intake_identifiers": _project(
        "预约编号",
        "每行一个批次的标准编号成员",
        "intake_identifier_members",
        {
            "batchId": ("batch_id", "预约批次 ID"),
            "kind": ("kind", "编号种类"),
            "value": ("value", "原编号"),
        },
        key=("batchId", "kind", "value"),
        relations={"batch": _link("intake_batches", "batchId")},
        target=("intake-batches", {"batchId": "batchId"}),
    ),
    "cage_cards": _project(
        "笼卡",
        "每行一张已保存笼卡",
        "intake_batches b JOIN json_each(b.payload, '$.cards') c ON c.type = 'object'",
        {
            "id": ("json_extract(c.value, '$.id')", "笼卡记录 ID"),
            "batchId": ("b.id", "预约批次 ID"),
            "sequence": ("c.key + 1", "批次内顺序", "integer"),
            "animalRecordId": ("json_extract(c.value, '$.qrId')", "笼卡 Animal Record ID"),
            "suggestedQuantity": ("json_extract(c.value, '$.suggestedQuantity')", "笼卡上填写的建议只数"),
        },
        key=("batchId", "sequence"),
        relations={
            "batch": _link("intake_batches", "batchId"),
            "placementTasks": Relation(
                "placement_tasks", ("batchId", "sequence"), ("batchId", "cardSequence"), many=True
            ),
        },
        target=("intake-batches", {"batchId": "batchId", "animalRecordId": "animalRecordId"}),
    ),
    "intake_receipts": _project(
        "接收记录",
        "每行一次有独立明细的批次接收",
        "intake_batches b JOIN json_each(b.payload, '$.receipts') r ON r.type = 'object' "
        "LEFT JOIN reception_registrations reg ON reg.batch_id=b.id AND reg.source_batch_version=b.updated_at "
        "AND b.updated_at != '' WHERE json_extract(r.value, '$.id') IS NOT NULL",
        {
            "id": ("json_extract(r.value, '$.id')", "接收明细 ID"),
            "batchId": ("b.id", "预约批次 ID"),
            "receiptDate": ("json_extract(r.value, '$.actualReceiptDate')", "实际到货日期", "date"),
            "cardCount": ("json_extract(r.value, '$.cardCount')", "到货笼卡数", "integer"),
            "actualQuantity": ("json_extract(r.value, '$.actualQuantity')", "本次到货登记只数", "integer"),
            "verifiedQuantity": (_RECEIPT_QUANTITY, "本次实际接收核实只数", "integer"),
            "plannedMoveInDate": ("json_extract(r.value, '$.plannedMoveInDate')", "计划入驻日期", "date"),
        },
        key=("batchId", "id"),
        relations={
            "batch": _link("intake_batches", "batchId"),
            "placementTasks": Relation("placement_tasks", ("batchId", "id"), ("batchId", "receiptId"), many=True),
        },
        target=("intake-batches", {"batchId": "batchId"}),
        description="批量标记已接收的批次可能只有批次状态，没有该明细。预约只数和人工登记只数是另外的口径。",
    ),
    "receptions": _project(
        "接收列表",
        "每行一个已接收批次",
        "intake_batches b LEFT JOIN reception_registrations r ON r.batch_id = b.id WHERE b.status = 'received'",
        {
            "id": ("b.id", "预约批次 ID"),
            "batchNo": ("b.batch_no", "批次编号"),
            "iacuc": ("b.iacuc", "伦理编号"),
            "supplier": ("b.supplier", "供应商"),
            "roomName": ("b.room_name", "预约饲养间名称"),
            "reservationQuantity": ("b.quantity", "预约只数", "integer"),
            "registeredQuantity": ("r.total_quantity", "人工登记只数", "integer"),
            "verifiedQuantity": _verified_quantity("r.total_quantity", "typeof(r.total_quantity)"),
            "registrationStatus": (
                "CASE WHEN r.id IS NULL THEN 'unconfirmed' WHEN r.source_batch_version != b.updated_at THEN 'stale' ELSE 'confirmed' END",
                "登记状态",
            ),
            "certificateCount": (
                "(SELECT COUNT(*) FROM reception_certificate_attachments a WHERE a.batch_id = b.id)",
                "合格证份数",
                "integer",
            ),
        },
        relations={
            "batch": _link("intake_batches", "id"),
            "receipts": _link("intake_receipts", "id", "batchId", many=True),
            "registration": _link("reception_registrations", "id", "batchId"),
        },
        target=("reception-list", {"batchId": "id"}),
        description="接收列表只含已接收批次。实际到货日期查接收明细，人工核对资料查独立接收登记。",
    ),
    "reception_registrations": _project(
        "独立接收登记",
        "每行一个版本化接收登记",
        "reception_registrations r LEFT JOIN intake_batches b ON b.id = r.batch_id",
        {
            "id": ("r.id", "登记 ID"),
            "batchId": ("r.batch_id", "预约批次 ID"),
            "quantity": ("r.total_quantity", "人工确认只数", "integer"),
            "verifiedQuantity": _verified_quantity("r.total_quantity", "typeof(r.total_quantity)"),
            "confirmedAt": ("json_extract(r.payload, '$.confirmedAt')", "人工确认时间"),
            "updatedAt": ("r.updated_at", "更新时间"),
        },
        relations={
            "batch": _link("intake_batches", "batchId"),
            "lines": _link("reception_registration_lines", "id", "registrationId", many=True),
        },
        target=("reception-list", {"batchId": "batchId"}),
    ),
    "reception_registration_lines": _project(
        "接收登记明细",
        "每行一条人工核对的到货明细",
        "reception_registrations r LEFT JOIN intake_batches b ON b.id = r.batch_id "
        "JOIN json_each(r.payload, '$.lines') l ON l.type = 'object'",
        {
            "id": ("json_extract(l.value, '$.id')", "登记明细 ID"),
            "registrationId": ("r.id", "登记 ID"),
            "batchId": ("r.batch_id", "预约批次 ID"),
            "position": ("l.key + 1", "明细序号", "integer"),
            "receiptId": ("json_extract(l.value, '$.receiptId')", "接收明细 ID"),
            "attachmentId": ("json_extract(l.value, '$.attachmentId')", "合格证附件 ID"),
            "quantity": ("json_extract(l.value, '$.quantity')", "核对只数", "integer"),
            "verifiedQuantity": _verified_quantity(
                "json_extract(l.value, '$.quantity')", "json_type(l.value, '$.quantity')"
            ),
            "strain": ("json_extract(l.value, '$.certificateStrain')", "证载品系"),
            "sex": ("json_extract(l.value, '$.sex')", "性别"),
            "grade": ("json_extract(l.value, '$.grade')", "证载等级"),
        },
        key=("registrationId", "position"),
        relations={
            "registration": _link("reception_registrations", "registrationId"),
            "receipt": Relation("intake_receipts", ("batchId", "receiptId"), ("batchId", "id")),
            "certificate": _link("reception_certificates", "attachmentId"),
        },
        target=("reception-list", {"batchId": "batchId"}),
    ),
    "reception_certificates": _project(
        "接收合格证",
        "每行一份已保存合格证",
        "reception_certificate_attachments",
        {
            "id": ("id", "合格证附件 ID"),
            "batchId": ("batch_id", "预约批次 ID"),
            "pageCount": ("page_count", "页数", "integer"),
            "createdAt": ("created_at", "上传时间"),
        },
        relations={"batch": _link("intake_batches", "batchId")},
        target=("reception-list", {"batchId": "batchId"}),
    ),
    "reception_certificate_runs": _project(
        "合格证识别记录",
        "每行一次合格证识别",
        "reception_certificate_runs",
        {
            "id": ("id", "识别记录 ID"),
            "batchId": ("batch_id", "预约批次 ID"),
            "attachmentId": ("attachment_id", "合格证附件 ID"),
            "status": ("status", "识别状态"),
            "createdAt": ("created_at", "开始时间"),
            "updatedAt": ("updated_at", "更新时间"),
        },
        relations={"certificate": _link("reception_certificates", "attachmentId")},
        target=("reception-list", {"batchId": "batchId"}),
    ),
    "quarantine_batches": _project(
        "检疫批次",
        "每行一个检疫批次",
        "quarantine_batches",
        {
            "id": ("id", "检疫批次 ID"),
            "batchNo": (
                "COALESCE(NULLIF(json_extract(payload, '$.batchNo'), ''), json_extract(payload, '$.name'))",
                "批次编号",
            ),
            "businessDate": ("json_extract(payload, '$.businessDate')", "业务日期", "date"),
            "completed": ("COALESCE(json_extract(payload, '$.completedAt'), '') != ''", "整批已确认完成", "boolean"),
            "completedAt": ("json_extract(payload, '$.completedAt')", "整批完成时间"),
            "updatedAt": ("updated_at", "更新时间"),
        },
        relations={
            "sources": _link("quarantine_sources", "id", "quarantineBatchId", many=True),
            "tests": _link("quarantine_tests", "id", "quarantineBatchId", many=True),
        },
        target=("quarantine-batches", {"batchId": "id"}),
        description="整批完成以明确的人工完成记录为准。检测报告出具属于单独状态。",
    ),
    "quarantine_sources": _project(
        "检疫来源",
        "每行一个检疫批次下的来源",
        "quarantine_batches b JOIN json_each(b.payload, '$.sources') s ON s.type = 'object'",
        {
            "id": ("json_extract(s.value, '$.id')", "检疫来源 ID"),
            "quarantineBatchId": ("b.id", "检疫批次 ID"),
            "batchId": ("NULLIF(json_extract(s.value, '$.intakeId'), '')", "关联预约批次 ID"),
            "supplier": ("json_extract(s.value, '$.supplier')", "供应商"),
            "iacuc": ("json_extract(s.value, '$.iacuc')", "来源伦理编号"),
            "pi": ("json_extract(s.value, '$.pi')", "来源项目负责人", "people"),
            "species": ("json_extract(s.value, '$.species')", "动物种类"),
            "intakeDate": ("json_extract(s.value, '$.intakeDate')", "来源留档日期", "date"),
        },
        key=("quarantineBatchId", "id"),
        relations={
            "quarantineBatch": _link("quarantine_batches", "quarantineBatchId"),
            "batch": _link("intake_batches", "batchId"),
        },
        target=("quarantine-batches", {"batchId": "quarantineBatchId"}),
        description="来源是建立检疫批次时的快照。手工录入的来源可以没有预约批次 ID。",
    ),
    "quarantine_tests": _project(
        "检疫检测记录",
        "每行一次留档检测或复检",
        "quarantine_tests",
        {
            "id": ("id", "检测记录 ID"),
            "quarantineBatchId": ("batch_id", "检疫批次 ID"),
            "method": ("json_extract(payload, '$.method')", "检测类别"),
            "state": ("json_extract(payload, '$.state')", "检测记录状态"),
            "samplingDate": ("json_extract(payload, '$.samplingDate')", "采样日期", "date"),
            "testDate": ("json_extract(payload, '$.testDate')", "检测日期", "date"),
            "retestOf": ("NULLIF(json_extract(payload, '$.retestOf'), '')", "复检来源 ID"),
            "correctionOf": ("NULLIF(json_extract(payload, '$.correctionOf'), '')", "更正来源 ID"),
            "updatedAt": ("updated_at", "更新时间"),
        },
        relations={
            "quarantineBatch": _link("quarantine_batches", "quarantineBatchId"),
            "reports": _link("quarantine_reports", "id", "testId", many=True),
            "attachments": _link("quarantine_attachments", "id", "testId", many=True),
        },
        target=("quarantine-batches", {"batchId": "quarantineBatchId", "testId": "id"}),
    ),
    "quarantine_reports": _project(
        "检疫报告",
        "每行一份正式报告版本",
        "quarantine_reports r JOIN quarantine_tests t ON t.id = r.test_id",
        {
            "id": ("r.id", "报告 ID"),
            "testId": ("r.test_id", "检测记录 ID"),
            "quarantineBatchId": ("t.batch_id", "检疫批次 ID"),
            "version": ("r.version", "报告版本", "integer"),
            "number": ("json_extract(r.payload, '$.number')", "报告编号"),
            "issuedDate": ("json_extract(r.payload, '$.issuedDate')", "出具日期", "date"),
            "issuedBy": ("json_extract(r.payload, '$.issuedBy.name')", "出具人", "people"),
        },
        relations={"test": _link("quarantine_tests", "testId")},
        target=("quarantine-reports", {"batchId": "quarantineBatchId", "reportId": "id"}),
    ),
    "quarantine_attachments": _project(
        "检疫附件",
        "每行一份未移除的检测附件",
        "quarantine_attachments WHERE COALESCE(json_extract(payload, '$.removed'), 0) = 0",
        {
            "id": ("id", "附件 ID"),
            "testId": ("test_id", "检测记录 ID"),
            "mediaType": ("json_extract(payload, '$.mime')", "媒体类型"),
            "updatedAt": ("updated_at", "更新时间"),
        },
        relations={"test": _link("quarantine_tests", "testId")},
    ),
    "inspections": _project(
        "巡检记录",
        "每行一次巡检",
        "animal_inspections",
        {
            "id": ("id", "巡检 ID"),
            "roomId": ("room_id", "饲养间 ID"),
            "roomName": ("room_name", "留档饲养间名称"),
            "facility": ("facility", "设施"),
            "status": ("status", "巡检状态"),
            "catalogVersion": ("catalog_version", "巡检目录版本"),
            "createdBy": ("created_by_name", "记录人", "people"),
            "submittedAt": ("submitted_at", "提交时间"),
            "updatedAt": ("updated_at", "更新时间"),
            "snapshotAnimalCount": ("json_extract(snapshot_json, '$.animalCount')", "巡检留档只数", "integer"),
        },
        relations={
            "room": _link("rooms", "roomId"),
            "findings": _link("inspection_findings", "id", "inspectionId", many=True),
            "answers": _link("inspection_answers", "id", "inspectionId", many=True),
            "catalogVersion": _link("inspection_catalog_versions", "catalogVersion", "version"),
        },
        target=("animal-inspection-records", {"inspectionId": "id"}),
        description="巡检留档只数来自当时的饲养间快照。查询当前实笼时使用最新占用记录。",
    ),
    "inspection_answers": _project(
        "巡检评估项",
        "每行一项巡检评估留档",
        "animal_inspection_answers",
        {
            "id": ("id", "评估项记录 ID"),
            "inspectionId": ("inspection_id", "巡检 ID"),
            "module": ("module_code", "评估模块"),
            "node": ("node_code", "评估项目"),
            "score": ("score", "已记分值", "integer"),
        },
        relations={"inspection": _link("inspections", "inspectionId")},
        target=("animal-inspection-records", {"inspectionId": "inspectionId"}),
    ),
    "inspection_findings": _project(
        "巡检异常",
        "每行一个巡检异常",
        "animal_inspection_findings",
        {
            "id": ("id", "巡检异常 ID"),
            "inspectionId": ("inspection_id", "巡检 ID"),
            "roomId": ("room_id", "饲养间 ID"),
            "module": ("module_code", "评估模块"),
            "severity": ("severity", "异常等级", "integer"),
            "status": ("status", "处置状态"),
            "responsible": ("responsible_name", "处置人员", "people"),
            "actionNote": ("action_note", "已登记处置说明"),
            "recheckDueDate": (
                "CASE WHEN date(julianday(substr(recheck_due_at,1,10)))=substr(recheck_due_at,1,10) THEN substr(recheck_due_at,1,10) END",
                "复查到期日期",
                "date",
            ),
            "resolvedAt": ("resolved_at", "结案时间"),
            "updatedAt": ("updated_at", "更新时间"),
        },
        relations={
            "inspection": _link("inspections", "inspectionId"),
            "room": _link("rooms", "roomId"),
            "events": _link("inspection_finding_events", "id", "findingId", many=True),
        },
        target=("animal-inspection-findings", {"findingId": "id"}),
        description="待复查状态为 pending_recheck。位置提示没有与占用记录绑定的业务外键。",
    ),
    "inspection_finding_events": _project(
        "巡检异常处置留档",
        "每行一次异常处置、复查或结案事件",
        "animal_inspection_finding_events",
        {
            "id": ("id", "处置事件 ID"),
            "findingId": ("finding_id", "异常 ID"),
            "eventType": ("event_type", "事件类型"),
            "note": ("note", "登记的事件说明"),
            "at": ("at", "事件时间"),
            "actor": ("actor_name", "记录人", "people"),
        },
        relations={"finding": _link("inspection_findings", "findingId")},
        target=("animal-inspection-findings", {"findingId": "findingId"}),
    ),
    "inspection_attachments": _project(
        "巡检附件",
        "每行一份巡检留档附件",
        "animal_inspection_attachments",
        {
            "id": ("id", "附件 ID"),
            "inspectionId": ("inspection_id", "巡检 ID"),
            "findingId": ("finding_id", "异常 ID"),
            "mediaType": ("mime_type", "媒体类型"),
            "createdAt": ("created_at", "上传时间"),
        },
        relations={
            "inspection": _link("inspections", "inspectionId"),
            "finding": _link("inspection_findings", "findingId"),
        },
    ),
    "inspection_catalog_versions": _project(
        "巡检标准版本",
        "每行一个巡检标准发布版本或草稿",
        "inspection_catalog_versions",
        {
            "version": ("version", "目录版本"),
            "status": ("status", "版本状态"),
            "importedAt": ("imported_at", "导入时间"),
        },
        key=("version",),
        relations={"nodes": _link("inspection_catalog_nodes", "version", "version", many=True)},
        target=("animal-inspection-standards", {"version": "version"}),
    ),
    "inspection_catalog_nodes": _project(
        "巡检标准目录项",
        "每行一个标准版本的项目",
        "inspection_catalog_nodes",
        {
            "version": ("version", "目录版本"),
            "code": ("code", "项目编码"),
            "name": ("name", "项目名称"),
            "module": ("module_code", "评估模块"),
            "nodeType": ("node_type", "项目类型"),
        },
        key=("version", "code"),
        relations={"catalogVersion": _link("inspection_catalog_versions", "version", "version")},
        target=("animal-inspection-standards", {"version": "version"}),
    ),
}
