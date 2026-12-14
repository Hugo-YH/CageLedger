import { CellText } from "../../../components/ui/CellText";
import { formatMoney } from "../../../components/money";
import { SelectionCheckbox } from "../../../components/ui/SelectionCheckbox";
import { formatPersonNames } from "../../../../domain/personNames";
import { Tag, Typography, type TableProps } from "antd";
import { FeeTypeTag } from "../../../components/BillingTags";
import { workflowTagColor } from "../../../components/billingTagColors";

import type { SettlementCandidate, SettlementCandidateListParams } from "../../../api/contracts";
import { SettlementCandidateActions } from "./SettlementCandidateActions";
import { SettlementColumnTitle } from "./SettlementColumnTitle";

const candidateWorkflowStatusMeta: Record<string, { label: string }> = {
  statement_generated: { label: "已生成" },
  statement_sent: { label: "已发起" },
  statement_locked: { label: "已归档" },
  statement_archived: { label: "未归档（已登记）" },
};

export interface SettlementColumnsOptions {
  selectedCandidates: SettlementCandidate[];
  allFilteredSelected: boolean;
  selectingAll: boolean;
  disabled?: boolean;
  total: number;
  params: SettlementCandidateListParams;
  filters: Record<string, string[]>;
  onToggleAll: () => void;
  onToggle: (candidate: SettlementCandidate, checked: boolean) => void;
  onSort: (column: NonNullable<SettlementCandidateListParams["sortKey"]>) => void;
  onFilter: (column: string, values: string[]) => void;
}

export function buildSettlementColumns(options: SettlementColumnsOptions): TableProps<SettlementCandidate>["columns"] {
  const {
    selectedCandidates,
    allFilteredSelected,
    selectingAll,
    disabled,
    total,
    params,
    filters,
    onToggleAll,
    onToggle,
    onSort,
    onFilter,
  } = options;
  const selectedIds = new Set(selectedCandidates.map((candidate) => candidate.id));
  return [
    {
      key: "selection",
      title: (
        <SelectionCheckbox
          aria-label="全选当前筛选结果结算项"
          checked={total > 0 && allFilteredSelected}
          indeterminate={!allFilteredSelected && selectedIds.size > 0}
          disabled={disabled || selectingAll || !total}
          onChange={onToggleAll}
        />
      ),
      width: 40,
      render: (_, candidate) => (
        <SelectionCheckbox
          aria-label={`选择 ${candidate.pi} ${candidate.month} 结算项`}
          checked={selectedIds.has(candidate.id)}
          disabled={disabled || candidate.totalAmount == null}
          onChange={(checked) => onToggle(candidate, checked)}
        />
      ),
    },
    ...(
      [
        { key: "month", label: "结算月份", width: 108 },
        { key: "pi", label: "项目负责人姓名", width: 138 },
        { key: "iacuc", label: "IACUC", width: 128 },
        { key: "feeType", label: "费用类型", width: 106 },
        { key: "amount", label: "金额", width: 112 },
        { key: "workflow", label: "结算状态", width: 108 },
        { key: "manager", label: "登记人员", width: 106 },
      ] as const
    ).map(({ key, label, width }) => ({
      key,
      // These values depend only on the immutable API row. Selection and commands
      // use external state and must always be evaluated with their latest callbacks.
      shouldCellUpdate: (row: SettlementCandidate, previous: SettlementCandidate) => row !== previous,
      dataIndex: key === "amount" ? "totalAmount" : key,
      width,
      align: key === "amount" ? ("right" as const) : undefined,
      title: (
        <SettlementColumnTitle
          column={key}
          label={label}
          params={params}
          values={filters[key] || []}
          onFilter={(values) => onFilter(key, values)}
          onSort={() => onSort(key)}
        />
      ),
      render: (_: unknown, candidate: SettlementCandidate) => {
        if (key === "pi")
          return (
            <CellText
              text={formatPersonNames(candidate.pi)}
              copyLabel="复制负责人"
              copyable={candidate.pi.length > 8}
            />
          );
        if (key === "feeType") return <FeeTypeTag feeType={candidate.feeType} />;
        if (key === "iacuc") {
          const text = candidate.iacucs.join("、") || candidate.error || "待检查";
          // A single short identifier needs no hidden Typography measurement tree.
          // Permit wrapping even at the minimum user-adjustable column width.
          if (candidate.iacucs.length === 1 && /^[A-Za-z0-9-]{1,10}$/.test(text))
            return (
              <span title={text} style={{ overflowWrap: "anywhere" }}>
                {text}
              </span>
            );
          return (
            <Typography.Paragraph
              style={{ margin: 0 }}
              title={text}
              ellipsis={{ rows: 2, expandable: true, symbol: "展开" }}
            >
              {candidate.iacucs.join("、") || "待检查"}
            </Typography.Paragraph>
          );
        }
        if (key === "manager") return <CellText text={candidate.manager || "-"} />;
        if (key === "workflow") {
          if (!candidate.hasWorkflow) return <Tag>未发起</Tag>;
          const meta = candidateWorkflowStatusMeta[candidate.workflowStatus || ""];
          return (
            <Tag color={workflowTagColor(candidate.workflowStatus || "statement_sent")}>{meta?.label || "已发起"}</Tag>
          );
        }
        if (key === "amount") return candidate.totalAmount == null ? "-" : formatMoney(candidate.totalAmount);
        return candidate[key];
      },
    })),
    {
      key: "actions",
      title: "操作",
      fixed: "right" as const,
      width: 144,
      minWidth: 132,
      render: (_, candidate) => <SettlementCandidateActions candidate={candidate} disabled={disabled} />,
    },
  ];
}
