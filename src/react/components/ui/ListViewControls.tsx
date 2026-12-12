import { ListRefreshStatus } from "./ListRefreshStatus";
export type { ListDensity } from "./useListPresentation";
import { ActionIcon } from "./ActionIcon";
import { Button, Flex, Tag } from "antd";
import { CloseOutlined } from "@ant-design/icons";
import { Button as MobileButton } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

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
  disabled = false,
  scope,
  refreshing,
  clearLabel = "清除全部筛选",
}: {
  filters: Record<string, string[]>;
  labels?: Record<string, string>;
  valueLabels?: Record<string, Record<string, string>>;
  onFiltersChange: (filters: Record<string, string[]>) => void;
  disabled?: boolean;
  scope?: React.ReactNode;
  refreshing?: boolean;
  clearLabel?: string;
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
  if (!applied.length && !scope && !refreshing) return null;
  if (mobile) {
    if (!applied.length) return null;
    return (
      <div className="app-list-view-controls mobile-command-list-controls">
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
          <MobileButton fill="none" color="primary" disabled={disabled} onClick={() => onFiltersChange({})}>
            <ActionIcon name="clear" /> {clearLabel}
          </MobileButton>
        </div>
      </div>
    );
  }
  return (
    <Flex align="center" gap={8} wrap className="app-list-view-controls">
      {scope}
      {refreshing && <ListRefreshStatus active />}
      {applied.length > 0 && (
        <Flex align="center" gap={8} wrap role="group" aria-label="已应用筛选">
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
          <Button
            icon={<ActionIcon name="clear" />}
            type="link"
            size="small"
            disabled={disabled}
            onClick={() => onFiltersChange({})}
          >
            {clearLabel}
          </Button>
        </Flex>
      )}
    </Flex>
  );
}
