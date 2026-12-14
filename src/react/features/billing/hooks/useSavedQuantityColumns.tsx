import { useMemo } from "react";
import { Space, Tag, Typography, type TableProps } from "antd";
import type { ColumnType } from "antd/es/table";
import { iacucExpiryStatus } from "../../../../domain/iacucValidity";
import { formatPersonNames } from "../../../../domain/personNames";
import type { QuantitySheetListItem } from "../../../api/contracts";
import { useIacucExpiry } from "../../../api/iacuc";
import { CellText } from "../../../components/ui/CellText";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { SelectionCheckbox } from "../../../components/ui/SelectionCheckbox";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { QuantityColumnTitle } from "../components/QuantityColumnTitle";
import type { useQuantitySheetSelection } from "./useQuantitySheetSelection";
import type { useSavedQuantityList } from "./useSavedQuantityList";

const quantityColumns = [
  { key: "month", label: "月份", width: 64, wide: 68 },
  { key: "roomName", label: "房间", width: 80, wide: 134 },
  { key: "pi", label: "项目负责人", width: 104, wide: 106 },
  { key: "owner", label: "实验负责人", width: 104, wide: 106 },
  { key: "iacuc", label: "IACUC", width: 78, wide: 82 },
  { key: "projectEndDate", label: "到期日", width: 88, wide: 122 },
  { key: "manager", label: "登记人员", width: 88, wide: 90 },
  { key: "updatedAt", label: "更新时间", width: 88, wide: 144 },
  { key: "lockedForSettlement", label: "状态", width: 74, wide: 76 },
] as const;

export const quantityFilterLabels = Object.fromEntries(quantityColumns.map(({ key, label }) => [key, label]));
export const optionalColumns = Object.fromEntries(
  quantityColumns
    .filter(({ key }) => ["roomName", "owner", "projectEndDate", "manager", "updatedAt"].includes(key))
    .map(({ key, label }) => [key, label]),
);

export function useSavedQuantityColumns({
  listState,
  selection,
  items,
  selectedIds,
  allFilteredSelected,
  mobile,
  onEdit,
  onPreview,
  onDelete,
}: {
  listState: ReturnType<typeof useSavedQuantityList>;
  selection: ReturnType<typeof useQuantitySheetSelection>;
  items: QuantitySheetListItem[];
  selectedIds: ReadonlySet<string>;
  allFilteredSelected: boolean;
  mobile: boolean;
  onEdit: (id: string) => void;
  onPreview: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const { filters, setFilters, params, setPage, setSort, blocked, data } = listState;
  const { selectingAll, toggle, toggleAll } = selection;
  const total = data?.page.total || 0;
  const wide = useMediaQuery("(min-width: 1440px)");
  const iacucExpiry = useIacucExpiry();
  const iacucExpiryByCode = useMemo(
    () =>
      new Map((iacucExpiry.data?.items || []).map((item) => [item.iacuc.trim().toUpperCase(), item.projectEndDate])),
    [iacucExpiry.data?.items],
  );
  return useMemo<TableProps<QuantitySheetListItem>["columns"]>(
    () => [
      {
        key: "selection",
        fixed: "start",
        width: 40,
        title: (
          <SelectionCheckbox
            aria-label="全选当前筛选结果统计表"
            disabled={blocked || selectingAll || !total}
            checked={total > 0 && allFilteredSelected}
            indeterminate={!allFilteredSelected && selectedIds.size > 0}
            onChange={(checked) =>
              void toggleAll(
                params,
                checked,
                total,
                items.map(({ id }) => id),
              )
            }
          />
        ),
        render: (_, item) => (
          <SelectionCheckbox
            aria-label={`选择 ${item.iacuc}`}
            checked={selectedIds.has(item.id)}
            disabled={blocked}
            onChange={(checked) => toggle(item.id, checked)}
          />
        ),
      },
      ...quantityColumns.map<ColumnType<QuantitySheetListItem>>(({ key, label, width: compact, wide: expanded }) => {
        const width = wide ? expanded : compact;
        if (key === "projectEndDate") {
          return {
            key,
            title: label,
            width,
            render: (_, item) => {
              const endDate = iacucExpiryByCode.get(item.iacuc.trim().toUpperCase());
              if (!endDate) return "—";
              const status = iacucExpiryStatus(endDate);
              return (
                <Tag color={status.color} style={{ whiteSpace: "normal", maxWidth: "100%" }}>
                  {status.label}
                </Tag>
              );
            },
          };
        }
        if (key === "lockedForSettlement") {
          return {
            key,
            title: label,
            width,
            fixed: "end",
            minWidth: compact,
            shouldCellUpdate: (row, previous) => row.lockedForSettlement !== previous.lockedForSettlement,
            render: (_, item) =>
              item.lockedForSettlement ? (
                <Tag title="该数量统计表已用于结算，不能编辑或删除。">结算锁定</Tag>
              ) : (
                <Typography.Text type="secondary">可编辑</Typography.Text>
              ),
          };
        }
        return {
          key,
          dataIndex: key,
          // MobileRecordList renders its own cards. This predicate runs only in the
          // desktop table and deliberately excludes expiry, selection and actions.
          shouldCellUpdate: (row, previous) => row[key] !== previous[key],
          width,
          title: (
            <QuantityColumnTitle
              column={key}
              label={label}
              params={params}
              values={filters[key] || []}
              onSort={() => {
                setSort((current) => ({ key, dir: current.key === key && current.dir === "asc" ? "desc" : "asc" }));
                setPage(1);
              }}
              onFilter={(values) => {
                setFilters((current) => ({ ...current, [key]: values }));
                setPage(1);
              }}
            />
          ),
          render: (value: string, item: QuantitySheetListItem) => {
            if (key === "updatedAt") return <span style={{ whiteSpace: "normal" }}>{formatTime(item.updatedAt)}</span>;
            const text = (key === "pi" || key === "owner" ? formatPersonNames(value) : value) || "—";
            return mobile ? (
              <span title={text}>{text}</span>
            ) : (
              <CellText text={text} copyable={key !== "month" && text !== "—"} copyLabel="复制完整内容" />
            );
          },
        };
      }),
      {
        key: "actions",
        title: "操作",
        fixed: "end",
        width: 148,
        minWidth: 148,
        align: "right",
        render: (_, item) => {
          const writeDisabled = blocked || item.lockedForSettlement;
          const buttonSize = mobile ? "middle" : "small";
          const preview = () => onPreview(item.id);
          const edit = () => onEdit(item.id);
          const confirmDelete = () => onDelete(item.id);
          return (
            <Space aria-label={`${item.iacuc}操作`} className="quantity-saved-row-actions" size={mobile ? 8 : 4}>
              <Button size={buttonSize} color="blue" variant="filled" disabled={blocked} onClick={preview}>
                预览
              </Button>
              <Button size={buttonSize} type="primary" disabled={writeDisabled} onClick={edit}>
                编辑
              </Button>
              <Button size={buttonSize} danger disabled={writeDisabled} onClick={confirmDelete}>
                删除
              </Button>
            </Space>
          );
        },
      },
    ],
    [
      allFilteredSelected,
      items,
      mobile,
      filters,
      iacucExpiryByCode,
      blocked,
      onEdit,
      onPreview,
      onDelete,
      params,
      selectedIds,
      selectingAll,
      setFilters,
      setPage,
      setSort,
      toggle,
      toggleAll,
      total,
      wide,
    ],
  );
}

function formatTime(value: string) {
  return value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "-";
}
