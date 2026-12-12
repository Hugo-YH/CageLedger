import { ResponsiveButton as Button } from "./ResponsiveButton";
import { Input } from "antd";
import type { SearchProps } from "antd/es/input/Search";
import { SearchBar } from "antd-mobile";
import { useLayoutEffect, useRef, useState } from "react";

import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { ActionIcon } from "./ActionIcon";
import { syncNativeField } from "./mobileFieldAttributes";

type ResponsiveSearchProps = Pick<
  SearchProps,
  "aria-label" | "placeholder" | "allowClear" | "className" | "enterButton"
> & {
  value?: string;
  onChange?: (value: string) => void;
  onSearch?: (value: string) => void;
};

export function ResponsiveSearch({ value, onChange, onSearch, ...props }: ResponsiveSearchProps) {
  const mobile = useIsMobileLayout();
  const [draft, setDraft] = useState("");
  const current = value ?? draft;
  function update(next: string) {
    if (value === undefined) setDraft(next);
    onChange?.(next);
  }
  if (mobile) return <MobileSearch {...props} value={current} onChange={update} onSearch={onSearch} />;
  return (
    <Input.Search {...props} value={current} onChange={(event) => update(event.target.value)} onSearch={onSearch} />
  );
}

function MobileSearch({
  value,
  onChange,
  onSearch,
  placeholder,
  allowClear,
  className,
  "aria-label": label,
}: ResponsiveSearchProps & { value: string }) {
  const searchBar = useRef<React.ComponentRef<typeof SearchBar>>(null);
  useLayoutEffect(
    () => syncNativeField(searchBar.current?.nativeElement, { "aria-label": label || placeholder }),
    [label, placeholder],
  );
  return (
    <div data-ui="mobile-input-action" className={className}>
      <SearchBar
        ref={searchBar}
        data-ui="mobile-search"
        style={{ "--height": "var(--cl-control-height-mobile)", "--placeholder-color": "var(--muted)" }}
        placeholder={placeholder}
        clearable={Boolean(allowClear)}
        value={value}
        onChange={onChange}
        onSearch={onSearch}
        onClear={() => onSearch?.("")}
      />
      {onSearch ? (
        <Button aria-label="搜索" icon={<ActionIcon name="search" />} onClick={() => onSearch(value)} />
      ) : null}
    </div>
  );
}
