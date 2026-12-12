import { Empty, Typography } from "antd";
import { Empty as MobileEmpty } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import type { ReactNode } from "react";

/** Shared empty-state hierarchy; callers retain ownership of recovery actions. */
export function EmptyState({ title, detail, action }: { title: string; detail?: ReactNode; action?: ReactNode }) {
  if (useIsMobileLayout())
    return (
      <div data-ui="empty-state" className="mobile-empty-state">
        <MobileEmpty
          description={
            <>
              <strong>{title}</strong>
              {detail && <div>{detail}</div>}
            </>
          }
        />
        {action}
      </div>
    );
  return (
    <Empty
      data-ui="empty-state"
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <div className="app-empty-state-content">
          <Typography.Text strong>{title}</Typography.Text>
          {detail != null && detail !== false ? (
            <Typography.Paragraph type="secondary">{detail}</Typography.Paragraph>
          ) : null}
        </div>
      }
    >
      {action}
    </Empty>
  );
}
