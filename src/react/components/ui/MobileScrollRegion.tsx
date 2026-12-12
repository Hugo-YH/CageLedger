import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

export function MobileScrollRegion({
  label,
  hint,
  className,
  children,
}: {
  label: string;
  hint: string;
  className: string;
  children: ReactNode;
}) {
  const mobile = useIsMobileLayout();
  const id = useId();
  const region = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const node = region.current;
    if (!node || !mobile) return;
    const measure = () => setOverflows(node.scrollWidth > node.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    return () => observer.disconnect();
  }, [mobile, children]);
  const scrollable = mobile && overflows;
  return (
    <>
      {scrollable && (
        <div className="app-visually-hidden" id={id}>
          {hint}
        </div>
      )}
      <div
        ref={region}
        className={className}
        role="region"
        aria-label={label}
        aria-describedby={scrollable ? id : undefined}
        tabIndex={scrollable ? 0 : undefined}
      >
        {children}
      </div>
    </>
  );
}
