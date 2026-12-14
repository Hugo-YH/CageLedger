import { ColumnSettings } from "./ColumnSettings";
import { useTableIdentity, type ListPresentation } from "./useListPresentation";
import { createContext, isValidElement, useContext, useMemo, type ReactNode } from "react";
import type { KeyboardEvent, SyntheticEvent, ThHTMLAttributes } from "react";
import { Table, type TableProps } from "antd";
import { Resizable, type ResizeCallbackData } from "react-resizable";

import { MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, pixelWidth } from "./tableColumnWidths";
import { useColumnWidths } from "./useColumnWidths";
import { ListRefreshStatus } from "./ListRefreshStatus";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { MobileRecordList } from "./MobileRecordList";

// Fixed-layout tables also render each title inside an inert body row to measure widths.
// Only the real header needs the filter query, popover, event handlers and selection controls.
const VisibleHeader = createContext(false);

function HeaderTitle({ label, children }: { label: string; children: ReactNode }) {
  return useContext(VisibleHeader) ? children : label;
}

const DEFAULT_COLUMN_WIDTH = 140;
const FLEX_SPACER_KEY = "__app_table_flex_spacer__";

type ResizableHeaderCellProps = ThHTMLAttributes<HTMLTableCellElement> & {
  width?: number;
  resizeLabel?: string;
  resizeMinimum?: number;
  onResize?: (event: SyntheticEvent, data: ResizeCallbackData) => void;
};

function ResizableHeaderCell({
  width,
  resizeLabel,
  resizeMinimum = MIN_COLUMN_WIDTH,
  onResize,
  children,
  ...restProps
}: ResizableHeaderCellProps) {
  if (!width || !onResize) {
    return (
      <th {...restProps}>
        <VisibleHeader value={true}>{children}</VisibleHeader>
      </th>
    );
  }
  const currentWidth = width;

  function handleKeyDown(event: KeyboardEvent<HTMLSpanElement>) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.key === "ArrowRight" ? 16 : -16;
    const nextWidth = Math.max(resizeMinimum, Math.min(MAX_COLUMN_WIDTH, currentWidth + step));
    onResize?.(event, { node: event.currentTarget, size: { width: nextWidth, height: 0 }, handle: "e" });
  }

  return (
    <Resizable
      className="app-table-resizable"
      height={0}
      maxConstraints={[MAX_COLUMN_WIDTH, 0]}
      minConstraints={[resizeMinimum, 0]}
      onResize={onResize}
      width={width}
      draggableOpts={{ enableUserSelectHack: false }}
      handle={
        <span
          aria-label={resizeLabel || "调整列宽"}
          aria-orientation="horizontal"
          aria-valuemax={MAX_COLUMN_WIDTH}
          aria-valuemin={resizeMinimum}
          aria-valuenow={width}
          className="react-resizable-handle"
          role="slider"
          tabIndex={0}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={handleKeyDown}
        />
      }
    >
      <th {...restProps}>
        <VisibleHeader value={true}>{children}</VisibleHeader>
      </th>
    </Resizable>
  );
}

function columnKey(column: { key?: React.Key; dataIndex?: unknown }, index: string): string {
  if (column.key != null) return String(column.key);
  if (typeof column.dataIndex === "string") return column.dataIndex;
  if (Array.isArray(column.dataIndex)) return column.dataIndex.join(".");
  return String(index);
}

function estimateColumnWidth(column: { title?: unknown; dataIndex?: unknown }): number {
  const label =
    typeof column.title === "string" ? column.title : typeof column.dataIndex === "string" ? column.dataIndex : "";
  const textWidth = Array.from(label).reduce(
    (total, char) => total + (/[\u3000-\u9fff\uff00-\uffef]/.test(char) ? 15 : 8),
    0,
  );
  return Math.max(DEFAULT_COLUMN_WIDTH, Math.min(320, Math.ceil(textWidth) + 48));
}

/** Standard server-side business list. Keep pagination and filtering in the domain hook. */
type TableColumn<RecordType> = NonNullable<TableProps<RecordType>["columns"]>[number];
type DataTableProps<RecordType> = TableProps<RecordType> & {
  resizeKey?: string;
  presentation?: ListPresentation;
  refreshing?: boolean;
  mobileRefresh?: () => Promise<void>;
  mobileSummary?: readonly string[];
};

function isRightFixedColumn<RecordType>(column: TableColumn<RecordType>): boolean {
  return column.fixed === "right" || column.fixed === "end";
}

export function DataTable<RecordType extends object>({
  mobileSummary,
  mobileRefresh,
  presentation,
  ...props
}: DataTableProps<RecordType>) {
  const mobile = useIsMobileLayout();
  const identity = useTableIdentity(props.resizeKey);
  if (mobile && mobileSummary)
    return <MobileRecordList<RecordType> {...props} mobileSummary={mobileSummary} mobileRefresh={mobileRefresh} />;
  return (
    <ResizableDataTable
      key={identity}
      {...props}
      resizeKey={identity}
      presentation={mobile ? undefined : presentation}
    />
  );
}

function ResizableDataTable<RecordType extends object>({
  className,
  presentation,
  resizeKey,
  scroll,
  components,
  size = "medium",
  refreshing,
  ...props
}: DataTableProps<RecordType>) {
  const tableClassName = ["app-data-table", className].filter(Boolean).join(" ");
  const { widths: overrides, resize } = useColumnWidths(resizeKey);
  const hidden = presentation?.hidden;
  const plainMeasure = Boolean(presentation && !components?.header?.cell);
  const sortKey = presentation?.sort?.key;
  const defaultOrder = presentation?.sort?.isDefault;
  const sortDirection = presentation?.sort?.dir;
  const { mergedColumns, totalWidth, hasFluidWidth } = useMemo(() => {
    let totalWidth = 0;
    let hasFluidWidth = false;
    function resolve(column: TableColumn<RecordType>, path: string, fixed = false): TableColumn<RecordType> {
      if (column.hidden) return column;
      const isFixed = fixed || Boolean(column.fixed);
      if ("children" in column) {
        return {
          ...column,
          children: column.children.map((child, index) => resolve(child, `${path}.${index}`, isFixed)),
        };
      }
      const colKey = columnKey(column, path);
      const semanticAlign =
        column.align ??
        (colKey === "selection" ? "center" : colKey === "actions" || colKey === "action" ? "right" : undefined);
      const explicitWidth = pixelWidth(column.width);
      // Relative CSS widths stay relative and are not given pixel-based resize handles.
      if (typeof column.width === "string" && explicitWidth === undefined) {
        hasFluidWidth = true;
        return column;
      }
      // Only a column with a known control group needs a custom minimum.
      // Its initial width remains independent of the keyboard/drag limit.
      const resizeMinimum = Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, pixelWidth(column.minWidth) ?? 0));
      const width = Math.max(resizeMinimum, overrides[colKey] ?? explicitWidth ?? estimateColumnWidth(column));
      const label =
        typeof column.title === "string"
          ? column.title
          : isValidElement<{ label?: string }>(column.title)
            ? column.title.props.label
            : undefined;
      totalWidth += width;
      const existingHeaderCell = column.onHeaderCell;
      return {
        ...column,
        ...(plainMeasure && isValidElement(column.title) && (label || colKey === "selection")
          ? { title: <HeaderTitle label={label ?? ""}>{column.title}</HeaderTitle> }
          : {}),
        ...(semanticAlign ? { align: semanticAlign } : {}),
        width,
        onHeaderCell: (cellColumn) => {
          const existingProps = existingHeaderCell?.(cellColumn) ?? {};
          return {
            ...existingProps,
            style: { ...existingProps.style, textAlign: semanticAlign ?? "left" },
            ...(sortKey === colKey && !defaultOrder
              ? { className: [existingProps.className, "app-table-user-sort"].filter(Boolean).join(" ") }
              : {}),
            ...(sortKey === colKey
              ? { "aria-sort": sortDirection === "asc" ? ("ascending" as const) : ("descending" as const) }
              : {}),
            width,
            resizeMinimum,
            resizeLabel: colKey === "selection" ? "调整选择列宽" : label ? `调整${label}列宽` : "调整列宽",
            onResize: (_event: SyntheticEvent, data?: ResizeCallbackData) => {
              if (!data) return;
              resize(colKey, data.size.width);
            },
          };
        },
      };
    }
    const resolvedColumns = props.columns?.flatMap((column, index) =>
      hidden?.includes(columnKey(column, String(index))) ? [] : [resolve(column, String(index))],
    );
    const rightFixedIndex = resolvedColumns?.findIndex(isRightFixedColumn) ?? -1;
    const flexSpacer: TableColumn<RecordType> = {
      key: FLEX_SPACER_KEY,
      title: null,
      className: "app-table-flex-spacer",
      render: () => null,
      onHeaderCell: () => ({ "aria-hidden": true }),
      onCell: () => ({ "aria-hidden": true }),
    };
    const mergedColumns =
      resolvedColumns && rightFixedIndex >= 0
        ? [...resolvedColumns.slice(0, rightFixedIndex), flexSpacer, ...resolvedColumns.slice(rightFixedIndex)]
        : resolvedColumns;
    return { mergedColumns, totalWidth: Math.ceil(totalWidth), hasFluidWidth };
  }, [overrides, props.columns, resize, hidden, plainMeasure, sortKey, sortDirection, defaultOrder]);

  const mergedComponents = useMemo(
    () => ({ ...components, header: { cell: ResizableHeaderCell, ...components?.header } }),
    [components],
  );
  const pager = props.pagination;
  const selectionWidth = props.rowSelection ? (pixelWidth(props.rowSelection.columnWidth) ?? 32) : 0;
  const expansionWidth =
    props.expandable?.expandedRowRender && props.expandable.showExpandColumn !== false
      ? (pixelWidth(props.expandable.columnWidth) ?? 48)
      : 0;
  const { x: requestedX, y, scrollToFirstRowOnChange } = scroll ?? {};
  const mergedScroll = useMemo(() => {
    const width = totalWidth + selectionWidth + expansionWidth;
    const x =
      typeof requestedX === "number"
        ? Math.max(requestedX, width)
        : (requestedX ?? (hasFluidWidth ? "max-content" : width || undefined));
    return { x, y, scrollToFirstRowOnChange };
  }, [requestedX, y, scrollToFirstRowOnChange, totalWidth, hasFluidWidth, selectionWidth, expansionWidth]);

  return (
    <>
      {refreshing !== undefined && <ListRefreshStatus active={refreshing} />}
      <Table<RecordType>
        {...props}
        pagination={
          presentation && pager
            ? {
                ...pager,
                showTotal: (total, range) => (
                  <>
                    {pager.showTotal?.(total, range)}
                    <ColumnSettings view={presentation} />
                  </>
                ),
              }
            : pager
        }
        className={tableClassName}
        columns={mergedColumns}
        components={mergedComponents}
        data-ui="data-table"
        scroll={mergedScroll}
        size={size === "middle" ? "medium" : size}
      />
    </>
  );
}
