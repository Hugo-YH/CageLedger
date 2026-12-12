import { useState } from "react";
import { FilterableColumnTitle } from "../../../components/FilterableTableHeader";
import { useIntakeFilterOptions } from "../../../api/intake";
import type { IntakeBatchStatus, IntakeListParams } from "../../../api/contracts";
import {
  intakeStatusLabel,
  intakePurposeLabel,
  normalizeIntakeBatchNo,
  normalizeIntakeOrderIdentifiers,
} from "../../../../domain/intake";

const normalizeBatchNumberSearch = (text: string) => text.replace(/（/g, "(").replace(/）/g, ")");

export function IntakeColumnTitle({
  column,
  label,
  params,
  values,
  onSort,
  onFilter,
}: {
  column: string;
  label: string;
  params: IntakeListParams;
  values: string[];
  onSort: () => void;
  onFilter: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const options = useIntakeFilterOptions(params, column, open);
  const displayOptions = (options.data?.items || []).map((option) => ({
    ...option,
    label:
      column === "status"
        ? (intakeStatusLabel(option.value as IntakeBatchStatus) ?? option.label)
        : column === "intakePurpose"
          ? intakePurposeLabel(option.value)
          : column === "batchNo"
            ? normalizeIntakeBatchNo(option.label)
            : column === "purchaseOrderNo"
              ? normalizeIntakeOrderIdentifiers({ purchaseOrderNo: option.label }).purchaseOrderNo
              : column === "intakeDate" && !option.value
                ? "待定"
                : option.label,
  }));

  return (
    <FilterableColumnTitle
      label={label}
      dateHierarchy={column === "intakeDate" ? "day" : undefined}
      normalizeSearchText={column === "batchNo" ? normalizeBatchNumberSearch : undefined}
      loading={options.isFetching}
      error={options.isError ? "无法读取筛选选项，请重试" : undefined}
      onRetry={() => void options.refetch()}
      options={displayOptions}
      values={values}
      onFilter={onFilter}
      onOpenChange={setOpen}
      onSort={onSort}
    />
  );
}
