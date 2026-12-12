import { SearchOutlined } from "@ant-design/icons";
import { Breadcrumb, Select, type MenuProps } from "antd";
import { isValidElement, useEffect, useRef, useState, type ComponentRef } from "react";
import { isWorkspaceView, type WorkspaceView } from "../../state/workspaceViews";

type Destination = { value: string; label: string; path: string[] };

function destinations(
  items: MenuProps["items"],
  visible: (view: WorkspaceView) => boolean,
  parents: string[] = [],
): Destination[] {
  return (items ?? []).flatMap((item): Destination[] => {
    if (!item || !("label" in item) || item.type === "group") return [];
    const title = isValidElement<{ children?: string }>(item.label) ? item.label.props.children : item.label;
    if (typeof title !== "string") return [];
    const path = [...parents, title];
    if ("children" in item) return destinations(item.children, visible, path);
    const key = String(item.key);
    if (key !== "project-home" && (!isWorkspaceView(key) || !visible(key))) return [];
    return [{ value: key, label: path.join(" / "), path }];
  });
}

/** Search only the live, permission-filtered menu. Jump through the same draft guard as a sidebar click. */
export function DesktopNavigation({
  items,
  current,
  visible,
  onNavigate,
  assistantSlot,
}: {
  items: MenuProps["items"];
  current: WorkspaceView;
  visible: (view: WorkspaceView) => boolean;
  assistantSlot: (node: HTMLDivElement | null) => void;
  onNavigate: (key: string) => void;
}) {
  const options = destinations(items, visible);
  const path =
    options.find(({ value }) => value === current)?.path ??
    (current === "billing-cage-map"
      ? ["饲养费管理", "动态笼位图核算"]
      : current === "technical-service-settlement"
        ? ["结算管理", "结算列表"]
        : []);
  const [open, setOpen] = useState(false);
  const input = useRef<ComponentRef<typeof Select>>(null);
  const previous = useRef<HTMLElement | null>(null);
  useEffect(() => {
    function jump(event: KeyboardEvent) {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "k" ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        event.defaultPrevented
      )
        return;
      if (document.querySelector("[data-cage-map-fullscreen]")) return;
      const focus = document.activeElement;
      if (
        focus instanceof HTMLElement &&
        !focus.closest("[data-ui=desktop-navigation]") &&
        (focus.isContentEditable || focus.matches("input,textarea,select,[role=textbox]"))
      )
        return;
      if (
        [...document.querySelectorAll<HTMLElement>('[role="dialog"],[aria-modal="true"],.ant-popover')].some(
          (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden",
        )
      )
        return;
      event.preventDefault();
      if (!focus?.closest("[data-ui=desktop-navigation]"))
        previous.current = focus instanceof HTMLElement ? focus : null;
      input.current?.focus();
      setOpen(true);
    }
    document.addEventListener("keydown", jump);
    return () => document.removeEventListener("keydown", jump);
  }, []);
  return (
    <div className="desktop-navigation" data-ui="desktop-navigation">
      <Breadcrumb
        key={current}
        aria-label="当前位置"
        items={[{ title: "工作台" }, ...path.map((title) => ({ title }))]}
      />
      <div className="desktop-navigation-actions">
        <Select
          ref={input}
          aria-label="搜索并前往页面"
          aria-keyshortcuts="Control+k Meta+k"
          prefix={<SearchOutlined aria-hidden />}
          placeholder="搜索页面  Ctrl / ⌘ K"
          showSearch={{ optionFilterProp: "label" }}
          value={null}
          open={open}
          options={options}
          popupMatchSelectWidth={336}
          notFoundContent="没有匹配的页面"
          onOpenChange={setOpen}
          onInputKeyDown={(event) => {
            if (event.key === "Escape") {
              setOpen(false);
              previous.current?.focus();
              previous.current = null;
            }
          }}
          onBlur={() => {
            previous.current = null;
          }}
          onSelect={(key) => {
            const origin = previous.current;
            previous.current = null;
            setOpen(false);
            if (origin && origin !== document.body && origin.isConnected) origin.focus({ preventScroll: true });
            onNavigate(String(key));
          }}
        />
        <div ref={assistantSlot} />
      </div>
    </div>
  );
}
