import { Space, type TableProps } from "antd";
import { SelectionCheckbox } from "../../../components/ui/SelectionCheckbox";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { CellText } from "../../../components/ui/CellText";
import { ProjectPeopleCopyButton } from "../../../components/ProjectPeopleCopyButton";
import { formatPersonNames } from "../../../../domain/personNames";
import { isDirectSampling, normalizeIntakeBatchNo, normalizeIntakeOrderIdentifiers } from "../../../../domain/intake";
import type { IntakeBatchListItem, IntakeListParams } from "../../../api/contracts";
import { IntakeColumnTitle } from "./IntakeColumnTitle";

export const intakeBatchFields = [
  { key: "intakeDate", label: "日期", width: 92, wide: 100 },
  { key: "roomName", label: "房间", width: 64, wide: 86 },
  { key: "purchaseOrderNo", label: "采购单号", width: 92, wide: 120 },
  { key: "batchNo", label: "批次编号", width: 94, wide: 128 },
  { key: "pi", label: "项目负责人", width: 104, wide: 112 },
  { key: "owner", label: "实验负责人", width: 104, wide: 112 },
  { key: "strainStandard", label: "品系", width: 46, wide: 66 },
  { key: "quantity", label: "数量", width: 64, wide: 70 },
  { key: "supplier", label: "购买单位", width: 90, wide: 100 },
  { key: "cardCount", label: "笼卡", width: 66, wide: 74 },
] as const;

type ColumnOptions = {
  wide: boolean;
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
  wide,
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
      width: 40,
      fixed: "start",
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
    ...intakeBatchFields.map(({ key, label, width, wide: expanded }) => ({
      key,
      dataIndex: key === "cardCount" ? "finalCardCount" : key,
      width: wide ? expanded : width,
      minWidth: Math.min(width, 56 + label.length * 14),
      fixed: key === "cardCount" ? ("end" as const) : undefined,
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
        if (key === "cardCount") return isDirectSampling(item) ? "无需笼卡" : item.finalCardCount;
        if (key === "owner") return <ProjectPeopleCopyButton item={item} disabled={actionBlocked} />;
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
              : key === "pi"
                ? formatPersonNames(String(value))
                : String(value);
        return <CellText text={text} copyable={text !== "-" && (key === "batchNo" || key === "purchaseOrderNo")} />;
      },
    })),
    {
      key: "actions",
      title: "操作",
      width: wide ? 108 : 102,
      minWidth: 102,
      align: "right",
      fixed: "end",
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
