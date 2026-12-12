import { CheckList, Empty, NavBar, Popup, SafeArea } from "antd-mobile";
import { useState } from "react";
import { ResponsiveSearch } from "./ResponsiveSearch";

type Choice = { value: string | number; label: string };
export function MobileSearchOptions({
  options,
  selected,
  title,
  choose,
  close,
  getContainer,
}: {
  options: Choice[];
  selected?: string | number;
  title: string;
  choose: (key: string | number) => void;
  close: () => void;
  getContainer: () => HTMLElement;
}) {
  const [query, setQuery] = useState("");
  const visible = options.filter((option) =>
    option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <Popup visible getContainer={getContainer} onMaskClick={close} onClose={close} bodyClassName="mobile-options">
      <NavBar onBack={close} back="取消" backIcon={false}>
        {title}
      </NavBar>
      <ResponsiveSearch value={query} onChange={setQuery} aria-label="搜索选项" placeholder="搜索选项" allowClear />
      <div className="mobile-options-scroll">
        {visible.length === 0 ? (
          <Empty description="没有匹配的选项" />
        ) : (
          <CheckList
            value={selected === undefined ? [] : [selected]}
            onChange={([key]) => {
              if (key != null) choose(key);
              close();
            }}
          >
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
