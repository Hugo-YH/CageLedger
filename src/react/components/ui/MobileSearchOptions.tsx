import { CheckList, Empty, NavBar, Popup, SafeArea } from "antd-mobile";
import { useState } from "react";
import { ResponsiveButton as Button } from "./ResponsiveButton";
import { ResponsiveSearch } from "./ResponsiveSearch";

type Choice = { value: string | number; label: string };
export function MobileSearchOptions({
  options,
  selected,
  title,
  choose,
  close,
  getContainer,
  manualInput,
}: {
  options: Choice[];
  selected?: string | number;
  title: string;
  choose: (key: string | number) => void;
  close: () => void;
  getContainer: () => HTMLElement;
  manualInput?: { placeholder: string; confirmText: string; loading?: boolean };
}) {
  const [query, setQuery] = useState("");
  const text = query.trim();
  const term = text.toLocaleLowerCase();
  const visible = options.filter(
    (option) =>
      option.label.toLocaleLowerCase().includes(term) ||
      (manualInput && String(option.value).toLocaleLowerCase().includes(term)),
  );
  const placeholder = manualInput?.placeholder ?? "搜索选项";
  function select(key: Choice["value"] | undefined) {
    if (key != null) choose(key);
    close();
  }
  return (
    <Popup
      visible
      getContainer={getContainer}
      onMaskClick={close}
      onClose={close}
      bodyClassName={manualInput ? "mobile-options mobile-options-editable" : "mobile-options"}
    >
      <NavBar
        onBack={close}
        back="取消"
        backIcon={false}
        right={
          manualInput && (
            <Button
              type="link"
              style={{ paddingInline: 4, whiteSpace: "nowrap" }}
              disabled={!text}
              onClick={() => select(text)}
            >
              {manualInput.confirmText}
            </Button>
          )
        }
      >
        {title}
      </NavBar>
      <ResponsiveSearch
        value={query}
        onChange={setQuery}
        aria-label={placeholder}
        placeholder={placeholder}
        allowClear
      />
      <div className="mobile-options-scroll">
        {visible.length === 0 ? (
          <Empty
            description={
              manualInput?.loading
                ? "正在读取候选项…"
                : manualInput
                  ? `没有匹配的选项，可手动输入后点“${manualInput.confirmText}”`
                  : "没有匹配的选项"
            }
          />
        ) : (
          <CheckList value={selected === undefined ? [] : [selected]} onChange={([key]) => select(key)}>
            {visible.map((item) => (
              <CheckList.Item key={item.value} value={item.value}>
                {item.label}
              </CheckList.Item>
            ))}
          </CheckList>
        )}
      </div>
      <SafeArea position="bottom" />
    </Popup>
  );
}
