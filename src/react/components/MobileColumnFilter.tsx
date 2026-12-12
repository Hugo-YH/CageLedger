import { DownOutlined, SortAscendingOutlined } from "@ant-design/icons";
import { Button, CheckList, Empty, ErrorBlock, Skeleton, Tag } from "antd-mobile";
import { useState } from "react";
import type { FilterableColumnTitleProps } from "./dateFilterModel";
import { DateFilterTree } from "./DateFilterTree";
import { Drawer } from "./ui/Drawer";
import { ResponsiveSearch } from "./ui/ResponsiveSearch";

export function MobileColumnFilter({
  label,
  values,
  options,
  loading,
  error,
  onRetry,
  onFilter,
  onSort,
  onOpenChange,
  filterable = true,
  normalizeSearchText,
  dateHierarchy,
}: FilterableColumnTitleProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  function toggle(show: boolean) {
    if (show) {
      setDraft(values);
      setSearch("");
    }
    setOpen(show);
    onOpenChange?.(show);
  }
  if (!filterable)
    return (
      <Button onClick={onSort} aria-label={`${label}，点击切换排序`}>
        {label}
        <SortAscendingOutlined />
      </Button>
    );
  const normalize = (v: string) => (normalizeSearchText?.(v) ?? v).toLocaleLowerCase("zh-CN");
  const query = normalize(search.trim());
  const matching = open ? options.filter((x) => normalize(x.label + " " + x.value).includes(query)) : [];
  return (
    <>
      <Button
        className="mobile-filter-trigger"
        aria-label={`筛选${label}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        fill={values.length ? "solid" : "outline"}
        color={values.length ? "primary" : "default"}
        onClick={() => toggle(true)}
      >
        {label}
        {values.length ? ` · ${values.length}` : ""} <DownOutlined />
      </Button>
      <Drawer
        open={open}
        placement="bottom"
        title={`筛选${label}`}
        onClose={() => toggle(false)}
        destroyOnHidden
        footer={
          <div className="mobile-filter-actions">
            <Button onClick={() => setDraft([])}>清空</Button>
            <Button
              color="primary"
              block
              onClick={() => {
                onFilter(draft);
                toggle(false);
              }}
            >
              应用{draft.length > 0 ? `（${draft.length}）` : ""}
            </Button>
          </div>
        }
      >
        <div className="mobile-filter-panel" aria-busy={loading}>
          <Button
            block
            fill="outline"
            color="primary"
            onClick={() => {
              onSort();
              toggle(false);
            }}
            aria-label={`${label}，点击切换排序`}
          >
            <SortAscendingOutlined /> 切换{label}排序
          </Button>
          <ResponsiveSearch
            aria-label={`搜索${label}筛选选项`}
            allowClear
            placeholder={`搜索${label}`}
            value={search}
            onChange={setSearch}
          />
          {draft.length > 0 && (
            <div className="mobile-filter-values" aria-label="已选条件">
              {draft.slice(0, 4).map((v) => (
                <Tag key={v} color="primary" fill="outline">
                  {options.find((opt) => opt.value === v)?.label || v || "空值"}
                </Tag>
              ))}
              {draft.length > 4 && `共 ${draft.length} 项`}
            </div>
          )}
          {error && (
            <ErrorBlock status="default" title="筛选选项加载失败" description={error}>
              {onRetry && <Button onClick={onRetry}>重试</Button>}
            </ErrorBlock>
          )}
          {loading && !options.length ? (
            <Skeleton.Paragraph lineCount={4} />
          ) : dateHierarchy ? (
            <DateFilterTree
              label={label}
              hierarchy={dateHierarchy}
              options={options}
              values={draft}
              search={search}
              onCheck={(target, checked) =>
                setDraft((prev) =>
                  checked ? [...new Set([...prev, ...target])] : prev.filter((v) => !target.includes(v)),
                )
              }
            />
          ) : matching.length ? (
            <CheckList multiple value={draft} onChange={(items) => setDraft(items.map(String))}>
              {matching.map((option) => (
                <CheckList.Item value={option.value} key={option.value}>
                  <span>{option.label}</span> <small>({option.count})</small>
                </CheckList.Item>
              ))}
            </CheckList>
          ) : (
            !error && <Empty description="没有匹配的筛选项" />
          )}
        </div>
      </Drawer>
    </>
  );
}
