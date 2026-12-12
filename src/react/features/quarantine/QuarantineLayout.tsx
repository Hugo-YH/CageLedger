import { DatePicker, Table, Tabs, type TableProps } from "antd";
import { Tabs as MobileTabs } from "antd-mobile";
import type { ReactNode } from "react";
import dayjs from "dayjs";
import { PageSkeleton } from "../../components/PageSkeleton";
import { DateInput } from "../../components/ui/DateInput";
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
  if (!mobile) return <Tabs {...options} items={items} />;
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
