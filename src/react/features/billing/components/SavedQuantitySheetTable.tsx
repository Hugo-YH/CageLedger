import type { ListPresentation } from "../../../components/ui/useListPresentation";
import { type TableProps } from "antd";
import { memo } from "react";
import type { QuantitySheetListItem } from "../../../api/contracts";
import { DataTable } from "../../../components/ui";
import { EmptyState } from "../../../components/ui/EmptyState";

export const SavedQuantitySheetTable = memo(function SavedQuantitySheetTable({
  pageSize,
  presentation,
  columns,
  items,
  refreshing,
}: {
  pageSize: number;
  presentation?: ListPresentation;
  columns: TableProps<QuantitySheetListItem>["columns"];
  items: QuantitySheetListItem[];
  refreshing: boolean;
}) {
  return (
    <DataTable
      presentation={presentation}
      size={presentation?.density}
      refreshing={presentation ? undefined : refreshing}
      // This list has no merged cells. A native row hover avoids updating
      // every cell through Table's hover context as long pages scroll.
      rowHoverable={!presentation}
      sticky={Boolean(presentation && pageSize > 10)}
      className="quantity-saved-table"
      styles={{ header: { cell: { paddingInline: 4 } }, body: { cell: { paddingInline: 4 } } }}
      columns={columns}
      dataSource={items}
      locale={{
        emptyText: (
          <EmptyState title="暂无匹配的数量统计表" detail="可调整列筛选，或在「录入数量统计表」中录入并保存统计表。" />
        ),
      }}
      pagination={false}
      resizeKey="quantity-saved"
      mobileSummary={[
        "iacuc",
        "month",
        "roomName",
        "pi",
        "owner",
        "projectEndDate",
        "manager",
        "updatedAt",
        "lockedForSettlement",
      ]}
      rowKey="id"
    />
  );
});
