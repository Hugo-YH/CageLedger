import { DEFAULT_LIST_PAGE_SIZE } from "../../../api/pagination";
import { formatPersonNames } from "../../../../domain/personNames";
import {
  documentReturnLabels,
  statementReturnState,
  reimbursementReturnState,
  workflowArchiveLabels,
  workflowUnlockStatus,
  workflowProgressLabels,
} from "../../../../domain/workflowStatus";
import { memo } from "react";
import { Button, Dropdown, Empty, Tag, Typography } from "antd";
import { FilterOutlined } from "@ant-design/icons";
import type { SessionUser } from "../../../api/contracts";
import type { BillingWorkflow } from "../../../api/workflows";
import { CellText } from "../../../components/ui/CellText";
import { formatMoney } from "../../../components/money";
import { DataTable } from "../../../components/ui";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import type { ListPresentation } from "../../../components/ui/useListPresentation";
import type { ListDensity } from "../../../components/ui/ListViewControls";
import { FeeTypeTag, ReimbursementReturnTag } from "../../../components/BillingTags";
import { workflowTagColor } from "../../../components/billingTagColors";
import { tagColors } from "../../../../theme/visual-system.mjs";
import { WorkflowColumnTitle } from "./WorkflowColumnTitle";
import { WorkflowTableActions } from "./WorkflowTableActions";
import { WorkflowLockCheckbox } from "./WorkflowLockControls";
import type { WorkflowRevokeTarget } from "./WorkflowRevokeModal";

export const BillingWorkflowTable = memo(function BillingWorkflowTable({
  user,
  items,
  refreshing,
  readOnly = false,
  density,
  pageSize = DEFAULT_LIST_PAGE_SIZE,
  presentation,
  filters,
  sourceType,
  onSourceChange,
  selectedLockable,
  allLockableSelected,
  hasLockableItems,
  onToggleLockable,
  onToggleAllLockable,
  onSort,
  onFilter,
  onRegister,
  onDetail,
  onRevoke,
}: {
  user: SessionUser;
  items: BillingWorkflow[];
  refreshing: boolean;
  readOnly?: boolean;
  pageSize?: number;
  presentation?: ListPresentation;
  density: ListDensity;
  filters: Record<string, string[]>;
  sourceType?: string;
  onSourceChange: (value: string) => void;
  selectedLockable: string[];
  allLockableSelected: boolean;
  hasLockableItems: boolean;
  onToggleLockable: (item: BillingWorkflow, checked: boolean) => void;
  onToggleAllLockable: () => void;
  onSort: (key: string) => void;
  onFilter: (key: string, values: string[]) => void;
  onRegister: (item: BillingWorkflow) => void;
  onDetail: (item: BillingWorkflow) => void;
  onRevoke: (target: WorkflowRevokeTarget) => void;
}) {
  const mobile = useIsMobileLayout();
  function columnTitle(column: string, label: string) {
    return (
      <WorkflowColumnTitle
        column={column}
        columnFilters={filters}
        sourceType={sourceType}
        label={label}
        values={filters[column] || []}
        onFilter={(values) => onFilter(column, values)}
        onSort={() => onSort(column)}
      />
    );
  }

  const columns = [
    ...(user.billingLockAllowed
      ? [
          {
            key: "selection",
            title: (
              <WorkflowLockCheckbox
                aria-label="全选当前页可锁定的结算流程"
                checked={allLockableSelected}
                indeterminate={!allLockableSelected && items.some((item) => selectedLockable.includes(item.id))}
                disabled={readOnly || !hasLockableItems}
                onChange={onToggleAllLockable}
              />
            ),
            width: 40,
            render: (_: unknown, item: BillingWorkflow) => (
              <WorkflowLockCheckbox
                aria-label={`选择 ${item.pi} ${item.month} 结算流程`}
                checked={selectedLockable.includes(item.id)}
                disabled={
                  readOnly || (item.workflowStatus !== "statement_sent" && item.workflowStatus !== "statement_archived")
                }
                onChange={(checked) => onToggleLockable(item, checked)}
              />
            ),
          },
        ]
      : []),
    { key: "month", title: columnTitle("month", "结算月份"), dataIndex: "month", width: 94 },
    {
      key: "pi",
      title: columnTitle("pi", "项目负责人"),
      dataIndex: "pi",
      width: 110,
      render: (value: string) =>
        mobile ? (
          formatPersonNames(value)
        ) : (
          <CellText text={formatPersonNames(value) || "-"} copyLabel="复制负责人" copyable={Boolean(value)} />
        ),
    },
    {
      key: "iacuc",
      title: columnTitle("iacuc", "IACUC"),
      width: 84,
      render: (_: unknown, item: BillingWorkflow) => (
        <Typography.Paragraph style={{ margin: 0 }} ellipsis={{ rows: 2, expandable: true, symbol: "展开" }}>
          {item.iacucs.join("、") || "-"}
        </Typography.Paragraph>
      ),
    },
    {
      key: "feeType",
      title: mobile ? (
        "费用类型"
      ) : (
        <span className={`filterable-column-title${sourceType ? " is-filtered" : ""}`}>
          <span>费用类型</span>
          <Dropdown
            trigger={["click"]}
            menu={{
              selectable: true,
              selectedKeys: [sourceType || "all"],
              items: [
                { key: "all", label: "全部费用" },
                { key: "feeding", label: "饲养费" },
                { key: "pi_merged_technical_service", label: "技术服务费" },
              ],
              onClick: ({ key }) => onSourceChange(key === "all" ? "" : key),
            }}
          >
            <Button
              type="text"
              size="small"
              className="table-filter-button"
              icon={<FilterOutlined />}
              aria-label="筛选费用类型"
              aria-pressed={Boolean(sourceType)}
            />
          </Dropdown>
        </span>
      ),
      width: 94,
      render: (_: unknown, item: BillingWorkflow) => (
        <FeeTypeTag feeType={item.sourceType === "pi_merged_technical_service" ? "technical_service" : "feeding"} />
      ),
    },
    {
      key: "totalAmount",
      title: columnTitle("totalAmount", "结算金额"),
      align: "right" as const,
      width: 94,
      render: (_: unknown, item: BillingWorkflow) => formatMoney(item.totalAmount ?? 0),
    },
    {
      key: "progress",
      title: columnTitle("progress", "办理进度"),
      width: 94,
      render: (_: unknown, item: BillingWorkflow) => {
        const progress = item.workflowStatus === "statement_locked" ? workflowUnlockStatus(item) : item.workflowStatus;
        return <Tag color={workflowTagColor(progress)}>{workflowProgressLabels[progress] || progress}</Tag>;
      },
    },
    {
      key: "archive",
      title: columnTitle("archive", "归档"),
      width: 66,
      render: (_: unknown, item: BillingWorkflow) => {
        const archived = item.workflowStatus === "statement_locked";
        return (
          <Tag color={archived ? tagColors.workflow.statement_locked : tagColors.status.default}>
            {workflowArchiveLabels[archived ? "archived" : "unarchived"]}
          </Tag>
        );
      },
    },
    {
      key: "signedStatementReturned",
      title: columnTitle("signedStatementReturned", "结算单"),
      width: 80,
      render: (_: unknown, item: BillingWorkflow) => {
        const state = statementReturnState(item);
        if (state === "unrecorded")
          return <Typography.Text type="secondary">{documentReturnLabels[state]}</Typography.Text>;
        return (
          <Tag color={state === "returned" ? tagColors.document.statement : tagColors.status.default}>
            <span className="app-visually-hidden">结算单 </span>
            {documentReturnLabels[state]}
          </Tag>
        );
      },
    },
    {
      key: "reimbursementFormReturned",
      title: columnTitle("reimbursementFormReturned", "报销单"),
      width: 80,
      render: (_: unknown, item: BillingWorkflow) => {
        const state = reimbursementReturnState(item);
        if (state === "not_required" || state === "unrecorded")
          return <Typography.Text type="secondary">{documentReturnLabels[state]}</Typography.Text>;
        return <ReimbursementReturnTag inColumn workflow={item} />;
      },
    },
    {
      key: "manager",
      title: columnTitle("manager", "登记人员"),
      width: 94,
      render: (_: unknown, item: BillingWorkflow) => item.manager || "-",
    },
    {
      key: "actions",
      title: "操作",
      fixed: "right" as const,
      width: user.billingLockAllowed ? 220 : 152,
      minWidth: user.billingLockAllowed ? 220 : 152,
      render: (_: unknown, item: BillingWorkflow) => (
        <WorkflowTableActions
          item={item}
          disabled={readOnly}
          canLock={Boolean(user.billingLockAllowed)}
          canWithdraw={item.canWithdraw ?? user.role === "admin"}
          onRegister={onRegister}
          onDetail={onDetail}
          onRevoke={onRevoke}
        />
      ),
    },
  ];

  return (
    <div className="ant-table-region" role="region" aria-label="结算流程表格" tabIndex={0}>
      <DataTable
        refreshing={mobile || !presentation ? refreshing : undefined}
        aria-busy={refreshing}
        className="antd-data-table reimbursement-table"
        styles={{ header: { cell: { paddingInline: 4 } }, body: { cell: { paddingInline: 4 } } }}
        size={density}
        presentation={presentation}
        sticky={!mobile && pageSize > 10}
        columns={columns}
        dataSource={items}
        locale={{
          emptyText: (
            <Empty
              description={
                sourceType || Object.values(filters).some((values) => values.length)
                  ? "没有符合当前筛选的结算流程"
                  : "当前没有结算流程"
              }
            />
          ),
        }}
        pagination={false}
        resizeKey="billing-workflows"
        mobileSummary={[
          "pi",
          "month",
          "feeType",
          "totalAmount",
          "progress",
          "archive",
          "signedStatementReturned",
          "reimbursementFormReturned",
        ]}
        rowKey="id"
      />
    </div>
  );
});
