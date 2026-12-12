import { SearchOutlined } from "@ant-design/icons";
import { Select, type MenuProps } from "antd";
import { isValidElement, useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { isWorkspaceView, type WorkspaceView } from "../../state/workspaceViews";

type Destination = { value: string; label: string };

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
    return [{ value: key, label: path.join(" / ") }];
  });
}

/** Search only the live, permission-filtered menu. Jump through the same draft guard as a sidebar click. */
export function DesktopNavigation({
  items,
  visible,
  onNavigate,
}: {
  items: MenuProps["items"];
  visible: (view: WorkspaceView) => boolean;
  onNavigate: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const input = useRef<ComponentRef<typeof Select>>(null);
  const previous = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open]);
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
      setOpen(true);
    }
    document.addEventListener("keydown", jump);
    return () => document.removeEventListener("keydown", jump);
  }, []);
  if (!open) return null;

  function closeAndRestoreFocus() {
    const origin = previous.current;
    previous.current = null;
    setOpen(false);
    if (origin?.isConnected) origin.focus({ preventScroll: true });
  }

  return (
    <div data-ui="desktop-navigation">
      <Select<string>
        ref={input}
        aria-label="搜索并前往页面"
        aria-keyshortcuts="Control+k Meta+k"
        prefix={<SearchOutlined aria-hidden />}
        placeholder="搜索页面"
        showSearch={{ optionFilterProp: "label" }}
        open
        options={destinations(items, visible)}
        notFoundContent="没有匹配的页面"
        onOpenChange={setOpen}
        onInputKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) closeAndRestoreFocus();
        }}
        onSelect={(key) => {
          closeAndRestoreFocus();
          onNavigate(key);
        }}
      />
    </div>
  );
}
