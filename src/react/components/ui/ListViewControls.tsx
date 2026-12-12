import { ListRefreshStatus } from "./ListRefreshStatus";
import { ColumnSettings } from "./ColumnSettings";
import type { ListDensity, ListPresentation } from "./useListPresentation";
import { ActionIcon } from "./ActionIcon";
import { Button, Flex, Segmented, Tag, Typography } from "antd";
import { CloseOutlined } from "@ant-design/icons";
import { Button as MobileButton } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

export type { ListDensity };

const filterLabels: Record<string, string> = {
  month: "月份",
  pi: "负责人",
  iacuc: "IACUC",
  manager: "登记人员",
  status: "状态",
  workflow: "结算状态",
  amount: "金额",
  totalAmount: "金额",
};

/** Applied filters are visible without reopening a column menu. */
export function ListViewControls({
  filters,
  labels = filterLabels,
  valueLabels,
  onFiltersChange,
  density,
  onDensity,
  disabled = false,
  presentation,
  scope,
  refreshing,
  clearLabel = "清除全部筛选",
  emptyHint = "全部结果 · 点击表头漏斗筛选",
}: {
  filters: Record<string, string[]>;
  labels?: Record<string, string>;
  valueLabels?: Record<string, Record<string, string>>;
  onFiltersChange: (filters: Record<string, string[]>) => void;
  density: ListDensity;
  onDensity: (value: ListDensity) => void;
  disabled?: boolean;
  presentation?: ListPresentation;
  scope?: React.ReactNode;
  refreshing?: boolean;
  clearLabel?: string;
  emptyHint?: string;
}) {
  const applied = Object.entries(filters).filter(([, values]) => values.length);
  const mobile = useIsMobileLayout();
  function clear(key: string) {
    const next = { ...filters };
    delete next[key];
    onFiltersChange(next);
  }
  function caption(key: string, values: string[]) {
    return `${labels[key] || filterLabels[key] || key}：${values.map((value) => valueLabels?.[key]?.[value] ?? value).join("、")}`;
  }
  if (mobile) {
    return (
      <div className="app-list-view-controls mobile-command-list-controls">
        <div className="mobile-command-list-tools">
          {applied.length ? (
            <MobileButton fill="none" color="primary" disabled={disabled} onClick={() => onFiltersChange({})}>
              <ActionIcon name="clear" /> {clearLabel}
            </MobileButton>
          ) : (
            <span>全部结果</span>
          )}
          <div role="group" aria-label="列表密度">
            {(["middle", "small"] as const).map((value) => (
              <MobileButton
                key={value}
                fill="none"
                size="small"
                aria-pressed={density === value}
                onClick={() => onDensity(value)}
              >
                {value === "middle" ? "标准" : "紧凑"}
              </MobileButton>
            ))}
          </div>
        </div>
        {applied.length > 0 && (
          <div className="mobile-command-chips" role="group" aria-label="已应用筛选">
            {applied.map(([key, values]) => (
              <MobileButton
                key={key}
                fill="outline"
                size="small"
                color="primary"
                disabled={disabled}
                onClick={() => clear(key)}
                aria-label={`清除筛选 ${caption(key, values)}`}
              >
                {caption(key, values)} <CloseOutlined aria-hidden />
              </MobileButton>
            ))}
          </div>
        )}
      </div>
    );
  }
  return (
    <Flex align="center" justify="space-between" gap={12} wrap className="app-list-view-controls">
      <Flex align="center" gap={8} wrap aria-label="已应用筛选" data-applied-filters={Boolean(applied.length)}>
        {refreshing !== undefined && <ListRefreshStatus active={refreshing} />}
        <Typography.Text type="secondary">{applied.length ? "当前筛选" : emptyHint}</Typography.Text>
        {applied.map(([key, values]) => (
          <Tag
            style={{ maxWidth: "100%", whiteSpace: "normal", overflowWrap: "anywhere", marginInlineEnd: 0 }}
            key={key}
            closable={!disabled}
            onClose={() => clear(key)}
          >
            {caption(key, values)}
          </Tag>
        ))}
        {applied.length ? (
          <Button
            icon={<ActionIcon name="clear" />}
            type="link"
            size="small"
            disabled={disabled}
            onClick={() => onFiltersChange({})}
          >
            {clearLabel}
          </Button>
        ) : null}
      </Flex>
      <Flex align="center" gap={8} wrap>
        {scope}
        <Segmented
          aria-label="表格密度"
          options={[
            { label: "标准", value: "middle" },
            { label: "紧凑", value: "small" },
          ]}
          value={density}
          onChange={(value) => onDensity(value as ListDensity)}
        />
        {presentation && <ColumnSettings view={presentation} />}
      </Flex>
    </Flex>
  );
}
