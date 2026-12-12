import { Space, Tag, type TableProps } from "antd";
import { SelectionCheckbox } from "../../../components/ui/SelectionCheckbox";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { CellText } from "../../../components/ui/CellText";
import { ProjectPeopleCopyButton } from "../../../components/ProjectPeopleCopyButton";
import { formatPersonNames } from "../../../../domain/personNames";
import {
  intakePurposeLabel,
  isDirectSampling,
  normalizeIntakeBatchNo,
  normalizeIntakeOrderIdentifiers,
} from "../../../../domain/intake";
import type { IntakeBatchListItem, IntakeListParams } from "../../../api/contracts";
import { IntakeStatusTag } from "./IntakeStatusTag";
import { IntakeColumnTitle } from "./IntakeColumnTitle";

type ColumnOptions = {
  selectedIds: Set<string>;
  total: number;
  allFilteredSelected: boolean;
  selectionBlocked: boolean;
  actionBlocked: boolean;
  filters: Record<string, string[]>;
  params: IntakeListParams;
  onToggleAll: () => void;
  onToggleItem: (item: IntakeBatchListItem, checked: boolean) => void;
  onSort: (key: string) => void;
  onFilter: (key: string, values: string[]) => void;
  onEdit: (item: IntakeBatchListItem) => void;
  onDelete: (item: IntakeBatchListItem) => void;
};

export function intakeBatchColumns({
  selectedIds,
  total,
  allFilteredSelected,
  selectionBlocked,
  actionBlocked,
  filters,
  params,
  onToggleAll,
  onToggleItem,
  onSort,
  onFilter,
  onEdit,
  onDelete,
}: ColumnOptions): TableProps<IntakeBatchListItem>["columns"] {
  return [
    {
      key: "selection",
      width: 48,
      minWidth: 48,
      fixed: "left",
      title: (
        <SelectionCheckbox
          aria-label="全选筛选结果"
          checked={total > 0 && allFilteredSelected}
          indeterminate={!allFilteredSelected && selectedIds.size > 0}
          disabled={selectionBlocked || !total}
          onChange={onToggleAll}
        />
      ),
      render: (_, item) => (
        <SelectionCheckbox
          aria-label={`选择 ${item.batchNo}`}
          checked={selectedIds.has(item.id)}
          disabled={actionBlocked}
          onChange={(checked) => onToggleItem(item, checked)}
        />
      ),
    },
    ...(
      [
        { key: "intakeDate", label: "接收日期", width: 128 },
        { key: "batchNo", label: "批次号", width: 200 },
        { key: "pi", label: "项目负责人", width: 136 },
        { key: "status", label: "状态", width: 96 },
        { key: "owner", label: "实验负责人", width: 136 },
        { key: "roomName", label: "房间", width: 96 },
        { key: "strainStandard", label: "品系", width: 160 },
        { key: "quantity", label: "数量", width: 88 },
        { key: "cardCount", label: "笼卡", width: 96 },
        { key: "intakePurpose", label: "接收用途", width: 120 },
        { key: "supplier", label: "购买单位", width: 128 },
        { key: "purchaseOrderNo", label: "采购单号", width: 168 },
      ] as const
    ).map(({ key, label, width }) => ({
      key,
      dataIndex: key === "cardCount" ? "finalCardCount" : key,
      width,
      minWidth: key === "strainStandard" ? 64 : Math.min(width, 56 + label.length * 14),
      align: key === "quantity" || key === "cardCount" ? ("right" as const) : undefined,
      title:
        key === "strainStandard" ? (
          label
        ) : (
          <IntakeColumnTitle
            column={key}
            label={label}
            params={params}
            values={filters[key] || []}
            onFilter={(values) => onFilter(key, values)}
            onSort={() => onSort(key)}
          />
        ),
      render: (_: unknown, item: IntakeBatchListItem) => {
        if (key === "status") return <IntakeStatusTag status={item.status} />;
        if (key === "intakePurpose")
          return (
            <Tag color={isDirectSampling(item) ? "blue" : undefined}>{intakePurposeLabel(item.intakePurpose)}</Tag>
          );
        if (key === "cardCount") return isDirectSampling(item) ? "无需笼卡" : item.finalCardCount;
        const value =
          key === "strainStandard"
            ? item.strainStandard || item.strainRaw
            : key === "purchaseOrderNo"
              ? normalizeIntakeOrderIdentifiers(item).purchaseOrderNo
              : item[key];
        const text =
          value == null || value === ""
            ? key === "intakeDate"
              ? "待定"
              : "-"
            : key === "batchNo"
              ? normalizeIntakeBatchNo(value)
              : key === "pi" || key === "owner"
                ? formatPersonNames(String(value))
                : String(value);
        if (key === "owner") {
          return <ProjectPeopleCopyButton item={item} disabled={actionBlocked} />;
        }
        return (
          <CellText
            text={text}
            copyable={text !== "-" && ["batchNo", "purchaseOrderNo", "orderNo", "iacuc"].includes(key)}
          />
        );
      },
    })),
    {
      key: "actions",
      title: "操作",
      width: 128,
      minWidth: 128,
      align: "right",
      fixed: "right",
      render: (_, item) => (
        <Space className="table-actions" size={8}>
          <Button size="small" disabled={actionBlocked} onClick={() => onEdit(item)}>
            编辑
          </Button>
          <Button size="small" danger disabled={actionBlocked} onClick={() => onDelete(item)}>
            删除
          </Button>
        </Space>
      ),
    },
  ];
}
