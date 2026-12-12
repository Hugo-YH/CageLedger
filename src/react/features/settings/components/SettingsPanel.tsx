import { Card, type CardProps } from "antd";
import { Card as MobileCard } from "antd-mobile";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";

/** Share settings content while keeping Ant Card's desktop size and header semantics. */
export function SettingsPanel(props: Pick<CardProps, "title" | "extra" | "className" | "size" | "style" | "children">) {
  const mobile = useIsMobileLayout();
  if (!mobile) return <Card {...props} />;
  const { title, extra, children, className, style } = props;
  return (
    <MobileCard
      className={["mobile-settings-panel", className].filter(Boolean).join(" ")}
      title={title}
      extra={extra}
      style={style}
    >
      {children}
    </MobileCard>
  );
}
