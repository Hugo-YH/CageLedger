import { MoreOutlined } from "@ant-design/icons";
import { Button, Dropdown, Space, Spin } from "antd";
import { useRef, type ReactNode } from "react";

import type { LowFrequencyAction } from "./CommandBar";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { MobileActionMenu } from "./MobilePageActions";
import { ResponsiveButton } from "./ResponsiveButton";

export function RowActions({
  children,
  lowFrequencyActions = [],
  ariaLabel = "行更多操作",
}: {
  children?: ReactNode;
  lowFrequencyActions?: LowFrequencyAction[];
  ariaLabel?: string;
}) {
  const moreActionsRef = useRef<HTMLButtonElement>(null);
  const mobile = useIsMobileLayout();
  if (mobile) {
    const extra = lowFrequencyActions[0];
    return (
      <div className="table-actions mobile-command-row">
        {children}
        {lowFrequencyActions.length > 1 ? (
          <MobileActionMenu label={ariaLabel} actions={lowFrequencyActions} />
        ) : extra ? (
          <ResponsiveButton
            disabled={extra.disabled}
            danger={extra.danger}
            loading={extra.loading}
            onClick={extra.onClick}
          >
            {extra.label}
          </ResponsiveButton>
        ) : null}
      </div>
    );
  }
  return (
    <Space className="table-actions" size={4}>
      {children}
      {lowFrequencyActions.length === 1 ? (
        <Button
          danger={lowFrequencyActions[0].danger}
          disabled={lowFrequencyActions[0].disabled || lowFrequencyActions[0].loading}
          loading={lowFrequencyActions[0].loading}
          onClick={lowFrequencyActions[0].onClick}
          size="small"
        >
          {lowFrequencyActions[0].label}
        </Button>
      ) : lowFrequencyActions.length > 1 ? (
        <Dropdown
          menu={{
            items: lowFrequencyActions.map((action) => ({
              key: action.key,
              danger: action.danger,
              disabled: action.disabled || action.loading,
              icon: action.loading ? <Spin size="small" /> : action.icon,
              label: action.label,
            })),
            onClick: ({ key }) => {
              moreActionsRef.current?.focus();
              lowFrequencyActions.find((action) => action.key === String(key))?.onClick();
            },
          }}
          trigger={["click"]}
        >
          <Button aria-label={ariaLabel} icon={<MoreOutlined aria-hidden />} ref={moreActionsRef} size="small">
            更多
          </Button>
        </Dropdown>
      ) : null}
    </Space>
  );
}
