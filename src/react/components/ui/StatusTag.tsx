import { Tag } from "antd";
import { Tag as MobileTag, type TagProps } from "antd-mobile";
import { type ReactNode } from "react";
import { tagColors } from "../../../theme/visual-system.mjs";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

export type StatusTone = "default" | "processing" | "success" | "warning" | "error";

const mobileColors: Record<StatusTone, TagProps["color"]> = {
  default: "default",
  processing: "primary",
  success: "success",
  warning: "warning",
  error: "danger",
};

export function StatusTag({ children, tone = "default" }: { children: ReactNode; tone?: StatusTone }) {
  const mobile = useIsMobileLayout();
  if (mobile)
    return (
      <MobileTag className="app-status-tag mobile-command-tag" fill="outline" color={mobileColors[tone]}>
        {children}
      </MobileTag>
    );
  return (
    <Tag className="app-status-tag" color={tagColors.status[tone]}>
      {children}
    </Tag>
  );
}
