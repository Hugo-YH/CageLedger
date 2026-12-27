import { ResponsiveSearch } from "./ui/ResponsiveSearch";
import { ActionIcon } from "./ui/ActionIcon";
import { ResponsiveButton as Button } from "./ui/ResponsiveButton";
import { Alert, Checkbox, Popover, Skeleton, Space, Typography } from "antd";
import { FilterOutlined } from "@ant-design/icons";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { DateFilterTree } from "./DateFilterTree";
import { useIsMobileLayout } from "../hooks/useIsMobileLayout";
import { MobileColumnFilter } from "./MobileColumnFilter";
import type { FilterableColumnTitleProps } from "./dateFilterModel";

export type { TableFilterOption, FilterableColumnTitleProps } from "./dateFilterModel";

export function FilterableColumnTitle(props: FilterableColumnTitleProps) {
  return useIsMobileLayout() ? <MobileColumnFilter {...props} /> : <DesktopColumnTitle {...props} />;
}

function DesktopColumnTitle({
  label,
  values,
  options,
  dateHierarchy,
  normalizeSearchText,
  loading = false,
  error,
  onRetry,
  filterable = true,
  onOpenChange,
  onSort,
  onFilter,
}: FilterableColumnTitleProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [multiple, setMultiple] = useState(false);
  const [selected, setSelected] = useState(values);
  const selectedRef = useRef(values);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<ComponentRef<typeof Button>>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(false);
  const panelId = useId();
  const [inMeasureRow, setInMeasureRow] = useState(false);
  useLayoutEffect(() => {
    if (!sameSelection(values, selectedRef.current)) {
      selectedRef.current = values;
      setSelected(values);
    }
  }, [values]);
  const closeAndRestoreFocus = useCallback(() => {
    openRef.current = false;
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!open) return;
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        !(event.target instanceof Node) ||
        (!panelRef.current?.contains(event.target) && !rootRef.current?.contains(event.target))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
    };
    document.addEventListener("keydown", onEscape, true);
    return () => document.removeEventListener("keydown", onEscape, true);
  }, [open, closeAndRestoreFocus]);

  useLayoutEffect(() => {
    const nextInMeasureRow = Boolean(rootRef.current?.closest(".ant-table-measure-row"));
    setInMeasureRow((current) => (current === nextInMeasureRow ? current : nextInMeasureRow));
  }, []);

  useEffect(() => {
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  // antd clones header titles into an aria-hidden measure row for width
  // tracking; keep that clone inert instead of duplicating focusable controls.
  if (inMeasureRow) {
    return (
      <span className="filterable-column-title" ref={rootRef}>
        {label}
      </span>
    );
  }

  function setPopoverOpen(next: boolean) {
    if (next) {
      selectedRef.current = values;
      setSelected(values);
      setSearch("");
    }
    openRef.current = next;
    setOpen(next);
  }
  function updateSelection(next: string[]) {
    if (!openRef.current) return;
    const current = [...new Set(next)];
    if (sameSelection(current, selectedRef.current)) return;
    selectedRef.current = current;
    setSelected(current);
    onFilter(current);
  }
  function toggleSelection(target: string[], checked: boolean) {
    if (checked) {
      updateSelection(multiple ? [...selectedRef.current, ...target] : target);
      return;
    }
    const removed = new Set(target);
    updateSelection(selectedRef.current.filter((value) => !removed.has(value)));
  }

  // Ant resolves a content callback even for a closed trigger. Defer the
  // work to an element inside the portal instead.
  // Keep filtering and building the option tree off the closed header path.
  const content = () => {
    const searchText = search.trim();
    const searchKey = (normalizeSearchText ? normalizeSearchText(searchText) : searchText).toLocaleLowerCase("zh-CN");
    const visibleOptions = options.filter((option) => {
      const text = `${option.label} ${option.value}`;
      return (normalizeSearchText ? normalizeSearchText(text) : text).toLocaleLowerCase("zh-CN").includes(searchKey);
    });
    const selectedValues = new Set(selected);
    return (
      <div
        ref={panelRef}
        id={panelId}
        className="table-filter-panel"
        data-ui="data-table-filter"
        role="group"
        aria-label={`筛选${label}选项`}
        aria-busy={loading}
      >
        <ResponsiveSearch
          aria-label={`搜索${label}筛选选项`}
          allowClear
          placeholder="搜索当前列"
          value={search}
          onChange={(value) => setSearch(value)}
        />
        <div className={dateHierarchy ? "table-date-filter-options" : "table-filter-options"}>
          {error ? (
            <Alert
              type="error"
              showIcon
              title="筛选选项加载失败"
              description={error}
              action={
                onRetry ? (
                  <Button icon={<ActionIcon name="refresh" />} size="small" onClick={onRetry}>
                    重试
                  </Button>
                ) : undefined
              }
            />
          ) : null}
          {loading && options.length > 0 ? (
            <Typography.Text type="secondary" role="status">
              正在更新筛选选项…
            </Typography.Text>
          ) : null}
          {loading && !options.length ? (
            <div role="status" aria-label={`${label}筛选选项正在加载`}>
              <span className="app-visually-hidden">{label}筛选选项正在加载</span>
              <Skeleton active paragraph={{ rows: 3 }} title={false} />
            </div>
          ) : error && !options.length ? null : dateHierarchy ? (
            <DateFilterTree
              label={label}
              hierarchy={dateHierarchy}
              options={options}
              search={search}
              values={selected}
              onCheck={toggleSelection}
            />
          ) : visibleOptions.length ? (
            <div className="table-filter-checkboxes">
              {visibleOptions.map((option) => (
                <Checkbox
                  key={option.value}
                  checked={selectedValues.has(option.value)}
                  onChange={(event) => toggleSelection([option.value], event.target.checked)}
                >
                  <span>{option.label}</span>
                  <small>{option.count}</small>
                </Checkbox>
              ))}
            </div>
          ) : (
            <p className="muted" role="status">
              {search.trim() ? "没有匹配的筛选项，请调整搜索内容。" : "当前列没有可选项。"}
            </p>
          )}
        </div>
        <Space className="table-filter-actions">
          <Checkbox checked={multiple} onChange={(event) => setMultiple(event.target.checked)}>
            多选
          </Checkbox>
          <Button size="small" type="text" onClick={() => updateSelection([])}>
            清空
          </Button>
          <Button size="small" type="primary" onClick={closeAndRestoreFocus}>
            完成
          </Button>
        </Space>
      </div>
    );
  };

  return (
    <span
      className={`filterable-column-title ${values.length ? "is-filtered" : ""} ${open ? "is-filter-open" : ""}`}
      ref={rootRef}
    >
      <Button
        className="table-sort-button"
        size="small"
        type="text"
        onClick={onSort}
        aria-label={`${label}，点击切换排序`}
      >
        <span>{label}</span>
      </Button>
      {filterable ? (
        <Popover
          content={<FilterPanel render={content} />}
          open={open}
          placement="bottomLeft"
          align={{
            offset: [0, 0],
            // Refreshing a wide table can scroll the trigger offscreen. A zero
            // threshold (shiftX: true) then follows it past the viewport edge.
            // Allow the panel to shift into view regardless of trigger distance.
            overflow: { adjustX: true, adjustY: true, shiftX: Number.NEGATIVE_INFINITY, shiftY: true },
          }}
          trigger="click"
          onOpenChange={setPopoverOpen}
          afterOpenChange={(opened) => {
            if (opened && openRef.current && rootRef.current?.contains(document.activeElement))
              panelRef.current?.querySelector<HTMLInputElement>("input.ant-input")?.focus({ preventScroll: true });
          }}
        >
          <Button
            ref={triggerRef}
            className="table-filter-button"
            icon={<FilterOutlined />}
            size="small"
            type="text"
            aria-label={`筛选${label}`}
            aria-pressed={values.length > 0}
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            onClick={(event) => event.stopPropagation()}
          />
        </Popover>
      ) : null}
    </span>
  );
}

function FilterPanel({ render }: { render: () => React.ReactNode }) {
  return render();
}

function sameSelection(left: string[], right: string[]) {
  const values = new Set(right);
  return left.length === values.size && left.every((value) => values.has(value));
}

export function FilterableTableHeader(props: FilterableColumnTitleProps) {
  return (
    <th className={`filterable-th ${props.values.length ? "is-filtered" : ""}`}>
      <FilterableColumnTitle {...props} />
    </th>
  );
}
