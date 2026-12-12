import { DEFAULT_LIST_PAGE_SIZE } from "../../../api/pagination";
import { memo } from "react";
import type { SettlementCandidate } from "../../../api/contracts";
import { DataTable } from "../../../components/ui";
import { EmptyState } from "../../../components/ui/EmptyState";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import type { ListPresentation } from "../../../components/ui/useListPresentation";
import type { ListDensity } from "../../../components/ui/ListViewControls";
import { buildSettlementColumns, type SettlementColumnsOptions } from "./settlementCandidateColumns";

export const SettlementCandidateTable = memo(function SettlementCandidateTable({
  items,
  refreshing,
  density,
  presentation,
  ...columnsOptions
}: SettlementColumnsOptions & {
  items: SettlementCandidate[];
  refreshing: boolean;
  presentation?: ListPresentation;
  density: ListDensity;
}) {
  const mobile = useIsMobileLayout();
  const columns = buildSettlementColumns(columnsOptions);
  return (
    <div
      className="ant-table-region settlement-candidate-list"
      role="region"
      tabIndex={0}
      aria-busy={refreshing}
      aria-label="结算管理列表"
    >
      <DataTable
        refreshing={mobile || !presentation ? refreshing : undefined}
        size={density}
        presentation={presentation}
        sticky={!mobile && (columnsOptions.params.limit ?? DEFAULT_LIST_PAGE_SIZE) > 10}
        columns={columns}
        dataSource={items}
        locale={{
          emptyText: <EmptyState title="暂无匹配的结算项" detail="可调整列筛选，或核对已保存的费用明细。" />,
        }}
        pagination={false}
        resizeKey="settlement-candidates"
        mobileSummary={["pi", "month", "feeType", "amount", "workflow"]}
        rowKey="id"
      />
    </div>
  );
});
