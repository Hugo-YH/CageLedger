import { MobileScrollRegion } from "./MobileScrollRegion";
import type { TableProps } from "antd";
import type { ColumnType } from "antd/es/table";
import { Button, Card, List, PullToRefresh } from "antd-mobile";
import { DownOutlined, UpOutlined } from "@ant-design/icons";
import { isValidElement, useId, useState, type ReactNode } from "react";
import { EmptyState } from "./EmptyState";
import { ListRefreshStatus } from "./ListRefreshStatus";
import { ResponsivePagination } from "./ResponsivePagination";

type Field<T> = { key: string; name: string; column: ColumnType<T> };

function field<T>(column: ColumnType<T>, index: number): Field<T> {
  const key = String(column.key ?? column.dataIndex ?? index);
  const title = column.title;
  const label = isValidElement<{ label?: string }>(title) ? title.props.label : undefined;
  return { key, column, name: label || (typeof title === "string" ? title : key) };
}

function renderValue<T extends object>(column: ColumnType<T>, item: T, index: number) {
  const value = column.dataIndex == null ? item : item[column.dataIndex as keyof T];
  const rendered = column.render ? column.render(value, item, index) : value;
  if (rendered && typeof rendered === "object" && !isValidElement(rendered) && "children" in rendered)
    return rendered.children;
  return rendered == null || rendered === "" ? "—" : (rendered as ReactNode);
}

function RecordCard<T extends object>({
  item,
  index,
  summary,
  other,
  selection,
  actions,
  className,
}: {
  item: T;
  index: number;
  summary: Field<T>[];
  other: Field<T>[];
  selection?: Field<T>;
  actions?: Field<T>;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const details = useId();
  const [main, ...important] = summary;
  function value(entry: Field<T>) {
    return (
      <div key={entry.key} className="mobile-record-value">
        <dt>{entry.name}</dt>
        <dd>{renderValue(entry.column, item, index)}</dd>
      </div>
    );
  }
  return (
    <article className={className} aria-label={`第 ${index + 1} 条记录`}>
      <Card className="mobile-record">
        <div className="mobile-record-heading">
          {selection && renderValue(selection.column, item, index)}
          <div>
            {main && (
              <>
                <span className="app-visually-hidden">{main.name}</span>
                {renderValue(main.column, item, index)}
              </>
            )}
          </div>
        </div>
        <dl>{important.map(value)}</dl>
        {other.length > 0 && (
          <dl hidden={!open} id={details}>
            {open && other.map(value)}
          </dl>
        )}
        {(other.length > 0 || actions) && (
          <div className="mobile-record-actions">
            {other.length > 0 && (
              <Button
                color="primary"
                fill="none"
                aria-expanded={open}
                aria-controls={details}
                onClick={() => setOpen(!open)}
              >
                {open ? "收起" : "详情"}
                {open ? <UpOutlined /> : <DownOutlined />}
              </Button>
            )}
            {actions && <div>{renderValue(actions.column, item, index)}</div>}
          </div>
        )}
      </Card>
    </article>
  );
}

/** Only flat, server-paged lists opt in. Column callbacks keep all domain permissions and formatting. */
export function MobileRecordList<T extends object>({
  columns = [],
  dataSource = [],
  rowKey = "key",
  rowClassName,
  onRow,
  locale,
  pagination,
  refreshing,
  size,
  mobileSummary,
  mobileRefresh,
}: TableProps<T> & { refreshing?: boolean; mobileRefresh?: () => Promise<void>; mobileSummary: readonly string[] }) {
  const fields = columns.filter((c) => !c.hidden).map((c, i) => field<T>(c, i));
  const selection = fields.find((f) => f.key === "selection");
  const actions = fields.find((f) => f.key === "actions" || f.key === "action");
  const data = fields.filter((f) => f !== selection && f !== actions);
  const summary = mobileSummary.flatMap((key) => data.filter((f) => f.key === key));
  const other = data.filter((f) => !summary.includes(f));
  const filters = data.filter((f) => isValidElement(f.column.title));
  const empty = locale?.emptyText;
  const content = (
    <div className="mobile-record-list" data-ui="mobile-record-list" data-density={size} aria-busy={refreshing}>
      {filters.length > 0 && (
        <MobileScrollRegion className="mobile-record-filters" label="筛选与排序" hint="左右滑动查看更多筛选项">
          {filters.map((f) => (
            <div key={f.key}>{f.column.title as ReactNode}</div>
          ))}
        </MobileScrollRegion>
      )}
      {selection && <div className="mobile-record-select">{selection.column.title as ReactNode}</div>}
      {refreshing !== undefined && <ListRefreshStatus active={refreshing} />}
      {!dataSource.length ? (
        typeof empty === "function" ? (
          empty()
        ) : (
          (empty ?? <EmptyState title="暂无记录" />)
        )
      ) : (
        <List className="mobile-record-items">
          {dataSource.map((item, index) => {
            const key = typeof rowKey === "function" ? rowKey(item, index) : String(item[rowKey as keyof T]);
            const row = onRow?.(item, index);
            return (
              <List.Item key={key} arrow={false}>
                <div className={row?.className} onAnimationEnd={row?.onAnimationEnd} onDoubleClick={row?.onDoubleClick}>
                  <RecordCard
                    item={item}
                    index={index}
                    summary={summary}
                    other={other}
                    actions={actions}
                    selection={selection}
                    className={typeof rowClassName === "function" ? rowClassName(item, index, 0) : rowClassName}
                  />
                </div>
              </List.Item>
            );
          })}
        </List>
      )}
      {pagination && <ResponsivePagination {...pagination} />}
    </div>
  );
  return mobileRefresh ? (
    <PullToRefresh disabled={refreshing} onRefresh={mobileRefresh}>
      {content}
    </PullToRefresh>
  ) : (
    content
  );
}
