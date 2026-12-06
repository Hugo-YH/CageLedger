import { Flex, Splitter } from "antd";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

export function CertificateLayout({ children: [original, editor] }: { children: [ReactNode, ReactNode] }) {
  const mobile = useIsMobileLayout();
  const layout = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(42.5);
  useEffect(() => {
    if (mobile) return;
    const separator = layout.current?.querySelector<HTMLElement>('[role="separator"]');
    if (!separator) return;
    separator.tabIndex = 0;
    separator.setAttribute("aria-label", "合格证原件分栏宽度");
    const resize = (event: KeyboardEvent) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Home") setWidth(30);
      else if (event.key === "End") setWidth(65);
      else setWidth((previous) => Math.max(30, Math.min(65, previous + (event.key === "ArrowLeft" ? -5 : 5))));
    };
    separator.addEventListener("keydown", resize);
    return () => separator.removeEventListener("keydown", resize);
  }, [mobile]);

  if (mobile)
    return (
      <Flex vertical gap="middle">
        {original}
        {editor}
      </Flex>
    );

  return (
    <div ref={layout}>
      <Splitter
        orientation="horizontal"
        lazy
        styles={{ root: { height: "auto" }, panel: { overflow: "visible" } }}
        onDraggerDoubleClick={() => setWidth(42.5)}
        onResizeEnd={([originalWidth, editorWidth]) => {
          const total = originalWidth + editorWidth;
          if (total) setWidth((originalWidth / total) * 100);
        }}
      >
        <Splitter.Panel size={`${width}%`} min="30%">
          {original}
        </Splitter.Panel>
        <Splitter.Panel size={`${100 - width}%`} min="35%">
          {editor}
        </Splitter.Panel>
      </Splitter>
    </div>
  );
}
