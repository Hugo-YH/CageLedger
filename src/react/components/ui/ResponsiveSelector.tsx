import { Selector, type SelectorProps } from "antd-mobile";
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";

function options(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="option"]'));
}

function setTabStop(items: HTMLElement[], active: HTMLElement | undefined, tabIndex: number) {
  for (const item of items) item.tabIndex = item === active ? tabIndex : -1;
}

// The mobile Selector exposes option roles without keyboard navigation. Use
// one tab stop inside this instance and keep all selection logic in Selector.
export function ResponsiveSelector<V extends string | number>({ tabIndex = 0, ...props }: SelectorProps<V>) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!root.current) return;
    const items = options(root.current);
    const enabled = items.filter((item, index) => {
      const disabled = Boolean(props.disabled || props.options[index]?.[props.fieldNames?.disabled ?? "disabled"]);
      item.setAttribute("aria-disabled", String(disabled));
      return !disabled;
    });
    const focused = enabled.find((item) => item === item.ownerDocument.activeElement);
    const selected = enabled.find((item) => item.getAttribute("aria-selected") === "true");
    setTabStop(items, focused ?? selected ?? enabled[0], tabIndex);
  });
  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (
      props.disabled ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.nativeEvent.isComposing
    )
      return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const enabled = options(event.currentTarget).filter((item) => item.getAttribute("aria-disabled") !== "true");
    const index = enabled.indexOf(target);
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case "Home":
        next = 0;
        break;
      case "End":
        next = enabled.length - 1;
        break;
      case "ArrowRight":
      case "ArrowDown":
        next = Math.min(index + 1, enabled.length - 1);
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = Math.max(index - 1, 0);
        break;
      case " ":
      case "Enter":
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) target.click();
        return;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    setTabStop(enabled, enabled[next], tabIndex);
    enabled[next].focus();
  }
  return (
    <div
      ref={root}
      role="presentation"
      data-ui="mobile-selector"
      onKeyDown={handleKey}
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;
        const item = event.target.closest<HTMLElement>('[role="option"]');
        if (!item || item.getAttribute("aria-disabled") === "true") return;
        setTabStop(options(event.currentTarget), item, tabIndex);
      }}
    >
      <Selector
        {...props}
        aria-multiselectable={props.multiple || undefined}
        aria-disabled={props.disabled || undefined}
      />
    </div>
  );
}
