import { Card, DatePicker, Table, Tabs, type TableProps } from "antd";
import { Tabs as MobileTabs } from "antd-mobile";
import type { ReactNode } from "react";
import dayjs from "dayjs";
import { PageSkeleton } from "../../components/PageSkeleton";
import { DateInput } from "../../components/ui/DateInput";
import { DataTable } from "../../components/ui/DataTable";
import { ListRefreshStatus } from "../../components/ui/ListRefreshStatus";
import { ListViewControls } from "../../components/ui/ListViewControls";
import { useListPresentation } from "../../components/ui/useListPresentation";
import { MobileRecordList } from "../../components/ui/MobileRecordList";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

export function QuarantineTabs({
  items,
  ...options
}: {
  className?: string;
  activeKey?: string;
  defaultActiveKey?: string;
  onChange?: (key: string) => void;
  "aria-label"?: string;
  items: { key: string; label: string; children?: ReactNode }[];
}) {
  const mobile = useIsMobileLayout();
  if (!mobile) return <Tabs {...options} classNames={{ header: "quarantine-tab-header" }} items={items} />;
  return (
    <MobileTabs {...options} style={{ "--content-padding": "0" }}>
      {items.map(({ key, label, children }) => (
        <MobileTabs.Tab key={key} title={label} destroyOnClose>
          {children}
        </MobileTabs.Tab>
      ))}
    </MobileTabs>
  );
}

type AppliedFilter = { label: string; value?: string; clear: () => void };

/** Only server-paged worklists use saved desktop layouts. Editors and report matrices
 * keep their dedicated headers and cell controls. */
export function QuarantineList<T extends object>({
  listKey,
  label,
  optionalColumns,
  applied,
  hint,
  scope,
  refreshing,
  mobileSummary,
  scroll,
  ...props
}: TableProps<T> & {
  listKey: string;
  label: string;
  optionalColumns: Record<string, string>;
  applied: Record<string, AppliedFilter>;
  hint: string;
  scope?: ReactNode;
  refreshing: boolean;
  mobileSummary?: readonly string[];
}) {
  const mobile = useIsMobileLayout();
  const entries = Object.entries(applied).filter(([, filter]) => filter.value);
  const filters = Object.fromEntries(entries.map(([key, filter]) => [key, [filter.value ?? ""]]));
  const presentation = useListPresentation(listKey, optionalColumns, filters);
  if (mobile)
    return (
      <>
        <ListRefreshStatus active={refreshing} />
        <QuarantineTable {...props} mobileSummary={mobileSummary} scroll={scroll} />
      </>
    );
  return (
    <Card classNames={{ body: "quarantine-list-body" }}>
      <ListViewControls
        filters={filters}
        labels={Object.fromEntries(entries.map(([key, filter]) => [key, filter.label]))}
        onFiltersChange={(next) => {
          for (const [key, filter] of entries) if (!Object.hasOwn(next, key)) filter.clear();
        }}
        emptyHint={hint}
        scope={scope}
        presentation={presentation}
        refreshing={refreshing}
        density={presentation.density}
        onDensity={presentation.setDensity}
      />
      <div role="region" aria-label={label} aria-busy={refreshing} tabIndex={0} className="quarantine-table-region">
        <DataTable<T>
          {...props}
          resizeKey={listKey}
          presentation={presentation}
          size={presentation.density}
          tableLayout="fixed"
        />
      </div>
    </Card>
  );
}

/** Server-paged records opt into cards. Locally paged, expandable and editable
 * matrices retain their table semantics and scroll inside the table only. */
export function QuarantineTable<T extends object>({
  mobileSummary,
  ...props
}: TableProps<T> & { mobileSummary?: readonly string[] }) {
  const mobile = useIsMobileLayout();
  if (mobile && mobileSummary && props.loading && !props.dataSource?.length)
    return <PageSkeleton embedded variant="table" label="列表" />;
  if (mobile && mobileSummary) return <MobileRecordList {...props} mobileSummary={mobileSummary} />;
  return (
    <>
      {mobile && <div className="quarantine-table-notice">左右滑动表格可查看其余列</div>}
      <Table<T> {...props} />
    </>
  );
}

export function QuarantineDateRange({
  label,
  from = "",
  to = "",
  onChange,
}: {
  label: string;
  from?: string;
  to?: string;
  onChange: (from: string, to: string) => void;
}) {
  const mobile = useIsMobileLayout();
  if (!mobile)
    return (
      <DatePicker.RangePicker
        aria-label={label + "范围"}
        className="quarantine-filter-wide"
        placeholder={label === "检测日期" ? ["检测起始日期", "检测结束日期"] : ["开始日期", "结束日期"]}
        value={from || to ? [from ? dayjs(from) : null, to ? dayjs(to) : null] : null}
        onChange={(dates) => onChange(dates?.[0]?.format("YYYY-MM-DD") ?? "", dates?.[1]?.format("YYYY-MM-DD") ?? "")}
      />
    );
  return (
    <>
      <div>
        <span>{label}（起）</span>
        <DateInput label={label + "起点"} value={from} max={to} onChange={(value) => onChange(value, to)} />
      </div>
      <div>
        <span>{label}（止）</span>
        <DateInput label={label + "终点"} value={to} min={from} onChange={(value) => onChange(from, value)} />
      </div>
    </>
  );
}
