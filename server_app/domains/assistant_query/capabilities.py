"""Retrieve schema and vetted business examples from the caller's visible catalog."""

from dataclasses import dataclass

from .planner_examples import EXAMPLE_VERSION, MAX_EXAMPLES, retrieve_query_examples


@dataclass(frozen=True)
class Capability:
    id: str
    label: str
    datasets: tuple[str, ...]
    vocabulary: tuple[str, ...]
    # One verified question, its data source, and how that source answers the question.
    example: tuple[str, str, str]


CAPABILITIES = (
    Capability(
        "reception",
        "预约、接收与笼卡",
        (
            "intake_batches",
            "intake_identifiers",
            "cage_cards",
            "intake_receipts",
            "receptions",
            "reception_registrations",
            "reception_registration_lines",
            "reception_certificates",
            "reception_certificate_runs",
        ),
        ("预约", "接收", "收货", "到货", "批次号", "供应商", "合格证", "笼卡", "进货", "签收"),
        ("上周实际分几次收货？", "intake_receipts", "按 receiptDate 筛实际接收周，一条接收明细算一次。"),
    ),
    Capability(
        "placement",
        "接收入房与待进驻",
        ("placement_tasks",),
        ("入房", "进房", "入驻", "进驻", "会来", "会到", "还没到", "待分配", "预留", "到几只"),
        (
            "按房间看接下来还有哪些进驻任务？",
            "placement_tasks",
            "按计划日 plannedMoveInDate 查 pending、reserved。已入房看 actualMoveInDate。整周预计入房需核对上周接收来源。",
        ),
    ),
    Capability(
        "housing",
        "饲养间、笼位与在养动物",
        ("rooms", "racks", "slots", "occupancies", "room_rack_layouts"),
        ("房间", "房号", "饲养间", "笼位", "笼架", "空位", "空笼", "在养", "养着", "养了", "占用", "布局"),
        ("还有多少空笼位？", "slots", "按 available=true 筛选，每个可用位置计一次。"),
    ),
    Capability(
        "quarantine",
        "检疫与检测报告",
        (
            "quarantine_batches",
            "quarantine_sources",
            "quarantine_tests",
            "quarantine_reports",
            "quarantine_attachments",
        ),
        ("检疫", "隔离", "检测", "复检", "采样", "检验", "出具报告"),
        (
            "有多少批检疫已经整批完成？",
            "quarantine_batches",
            "按 completed=true 数批次。出具一份报告不能代替整批完成。",
        ),
    ),
    Capability(
        "inspection",
        "巡检、异常与复查",
        (
            "inspections",
            "inspection_answers",
            "inspection_findings",
            "inspection_finding_events",
            "inspection_attachments",
            "inspection_catalog_versions",
            "inspection_catalog_nodes",
        ),
        ("巡检", "巡查", "复查", "异常处置", "结案", "评估项", "异常等级", "待复核"),
        ("巡检发现有哪些还等着复查？", "inspection_findings", "筛 status=pending_recheck；期限看 recheckDueDate。"),
    ),
    Capability(
        "ledger",
        "数量统计与每日结余",
        ("quantity_sheets", "quantity_rows"),
        ("数量表", "数量统计", "台账", "结余", "存栏", "转出", "转入", "分笼"),
        ("每张表到指定日期登记了多少笼？", "quantity_rows", "各表分别取截至目标日可核实的笼数结余，不跨日累加余额。"),
    ),
    Capability(
        "feeding",
        "月度饲养费",
        ("feeding_fee_monthly",),
        ("饲养费", "喂养费", "应缴", "单位支持", "减免", "产生额"),
        (
            "负责人上个月的应缴饲养费是多少？",
            "feeding_fee_monthly",
            "使用 feeding_fee 意图，按月和原始负责人组合核算；先用冻结账单，再用数量统计表暂算。",
        ),
    ),
    Capability(
        "service",
        "技术服务与费用",
        ("technical_service_catalog", "technical_service_sheets", "technical_service_rows"),
        ("技术服务", "服务费", "服务项目", "服务单", "内外部单价"),
        (
            "对比各设施登记的技术服务费。",
            "technical_service_sheets",
            "按 facility 分组求和 amount。服务目录的单价不代表已登记金额。",
        ),
    ),
    Capability(
        "settlement",
        "结算单与报销登记",
        (
            "billing_workflows",
            "billing_statement_versions",
            "billing_statement_sources",
            "billing_workflow_events",
            "billing_workflow_attachments",
            "billing_reimbursement_forms",
        ),
        ("账单", "单据", "结算", "开单", "报销", "归档", "交回", "冻结", "发票", "到账"),
        (
            "交回的报销单登记了多少金额？",
            "billing_reimbursement_forms",
            "按交回报销单汇总已登记 amount。财务实收需对应到账凭证。",
        ),
    ),
    Capability(
        "historical_billing",
        "历史计费、应收与核销",
        (
            "billing_rules",
            "billing_adjustments",
            "legacy_billing_statements",
            "legacy_billing_statement_lines",
            "legacy_reimbursement_records",
            "legacy_reimbursement_obligations",
            "legacy_reimbursement_claims",
            "legacy_reimbursement_funding_lines",
            "legacy_reimbursement_allocations",
            "legacy_reimbursement_attachments",
        ),
        ("历史报销", "旧台账", "旧结算", "核销", "历史计费", "历史结算", "应收"),
        (
            "历史报销申请还有多少金额没有分配？",
            "legacy_reimbursement_claims",
            "汇总历史报销单的 unallocated。旧台账只核对留档，不与迁移后的结算流程叠加。",
        ),
    ),
    Capability(
        "people",
        "伦理项目与人员目录",
        ("iacuc_projects", "principal_identities", "researchers", "project_sync_snapshots"),
        ("伦理", "iacuc", "人员", "负责人", "经费来源", "课题", "实验申请", "部门", "别名"),
        ("实验人员登记在哪个部门？", "researchers", "用 name 或 alias 查实验人员目录，读 department；保留同名记录。"),
    ),
    Capability(
        "feedback",
        "反馈与评论",
        ("feedback", "feedback_comments", "feedback_attachments", "feedback_encounters"),
        ("反馈", "评论", "遇到人数", "遇到过", "意见", "工单"),
        (
            "按模块比较反馈条数。",
            "feedback",
            "按 module 分组计数，只统计本地留档。反馈条数、评论条数和遇到人数分别统计。",
        ),
    ),
    Capability(
        "system",
        "系统管理与审计",
        ("audit_events", "system_users", "system_features", "system_performance"),
        ("审计", "账号", "帐号", "账户", "日志", "开关", "运行快照", "采样间隔", "系统功能", "启用", "停用"),
        ("哪些账号已停用？", "system_users", "按 active=false 查站内账号状态，和实验人员目录分别核对。"),
    ),
    Capability(
        "quality",
        "数据核查",
        ("data_quality_scans", "data_quality_issues", "data_quality_observations"),
        ("数据核查", "核查批次", "质量问题", "数据质量", "核查规则", "数据检查"),
        ("按状态统计数据核查发现。", "data_quality_issues", "按 status 分组数发现项；同一发现可出现在多次扫描中。"),
    ),
)

# The schema lists what can be read. These rules describe which business fact a read establishes.
_SOURCE_GUIDE = {
    "intake_receipts": "实际收货、签收或接收次数按 receiptDate 筛选后 count；到货笼数 sum(cardCount)。用户问所有到货时，无需批号。",
    "reception_registrations": "confirmedAt 是人工登记确认时间；只数以当前有效版本 verifiedQuantity 核实。",
    "reception_registration_lines": "按品种或逐批明细核实只数时用 verifiedQuantity。筛实际接收日期用 receipt.receiptDate。",
    "placement_tasks": "计划进驻看 plannedMoveInDate；已经入房的任务用 actualMoveInDate notNull。统计任务条数用 count；任务全设施汇总无需房号。问题要日期时直接返回日期字段。",
    "rooms": "饲养间个数 count；列饲养间名称返回 name。笼架、笼位分别按各自的记录统计。",
    "quarantine_batches": "已整批完成筛 completed=true，未整批完成筛 false。用户可见批号取 batchNo。",
    "inspection_findings": "等待复查筛 status=pending_recheck；最迟应复查日期用 max(recheckDueDate)，最早则 min。",
    "quantity_sheets": "月度表按 month 筛选。表登记在哪些房间看 roomName，同名值可分组列出。",
    "feeding_fee_monthly": "产生额、支持额、应缴额对应 grossAmount、supportAmount、payableAmount；优先使用人员月份饲养费意图。",
    "technical_service_sheets": "已保存技术服务费用 sum(amount)；各个设施分别计费须 groupBy facility。日级费用要按逐日明细。",
    "billing_reimbursement_forms": "交回报销单的单号 documentNumber，登记金额 amount。登记金额和到账金额分开核实。",
    "legacy_reimbursement_claims": "旧台账报销单查 documentNumber，经费负责人是 owner；未分配金额是 unallocated。",
    "researchers": "实验人员按 name 或 alias 匹配；询问所在部门返回 department。保留同名和无匹配结果。",
    "feedback": "每条反馈计一次；按模块分组用 module；查有评论的反馈数用 comments 关联判断是否存在。",
    "feedback_comments": "每条可见评论计一次；查具体反馈用 feedback.number。评论正文未开放查询。",
    "feedback_encounters": "count 是同一反馈内点了‘我也遇到’的账号数。跨反馈求和只能得到各条登记人数之和，无法按账号去重。",
    "system_users": "active 是账号当前是否启用，displayName 是显示姓名。区分当前状态、实际登录记录与实验人员目录。",
    "audit_events": "每行是一条已留档的操作事件，at 是操作时间。只按可核实的动作类型查询。",
    "data_quality_scans": "历次扫描记录的发现条数用 sum(findingCount)，扫描次数用 count。当前问题去重后需另查问题目录。",
}

_CONTEXT_SOURCES = {"current_animals": ("occupancies", "quantity_rows"), "feeding_fee": ("feeding_fee_monthly",)}


def mentions_business_topic(text):
    return any(term in text.casefold() for group in CAPABILITIES for term in group.vocabulary)


def planner_catalog(catalog, question, *, previous_datasets=(), context_kind=None):
    """Narrow field definitions, keeping a complete directory of authorized capabilities.

    Retrieval affects the amount of metadata shown, never query authorization. An
    unfamiliar standalone expression gets the full visible schema for planning.
    """
    schemas = {item["id"]: item for item in catalog["datasets"]}
    examples = retrieve_query_examples(question, schemas)
    matched_sources = {example.query["dataset"] for example in examples}
    previous = set(previous_datasets) | set(_CONTEXT_SOURCES.get(context_kind, ()))
    text = question.casefold()
    directory = []
    selected = set()
    selected_groups = []
    for group in CAPABILITIES:
        visible = [name for name in group.datasets if name in schemas]
        if not visible:
            continue
        label = (
            group.label
            if len(visible) == len(group.datasets)
            else "、".join(schemas[name]["label"] for name in visible)
        )
        entry = {"id": group.id, "label": label, "datasets": visible}
        # A lexical hit is a schema shortlist only. A casual expression can
        # refer to another event; give the planner its authoritative business
        # definition without exposing any records or unavailable sources.
        question_example, source, rule = group.example
        if source in visible:
            entry["example"] = {"question": question_example, "dataset": source, "basis": rule}
        directory.append(entry)
        relevant = (
            any(term in text for term in group.vocabulary)
            or any(name in text or schemas[name]["label"] in text for name in visible)
            or not matched_sources.isdisjoint(visible)
            or not previous.isdisjoint(visible)
        )
        if relevant:
            selected.update(visible)
            selected_groups.append(group.id)

    if selected:
        # Keep the join fields of referenced datasets, including cross-module queries.
        related = {link["dataset"] for name in selected for link in schemas[name]["relations"]}
        selected.update(related.intersection(schemas))
    else:
        selected.update(schemas)
    guide = {name: rule for name, rule in _SOURCE_GUIDE.items() if name in selected}
    return {
        "capabilities": directory,
        "selectedCapabilities": selected_groups,
        "sourceGuide": guide,
        **(
            {
                "queryExamplesVersion": EXAMPLE_VERSION,
                "queryExamples": [
                    {"question": example.question, "basis": example.basis, "queries": [example.query]}
                    for example in examples[:MAX_EXAMPLES]
                ],
            }
            if examples
            else {}
        ),
        "datasets": [item for name, item in schemas.items() if name in selected],
        "limit": catalog["limit"],
    }
