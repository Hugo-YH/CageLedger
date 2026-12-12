import { DownOutlined, FilterOutlined, UpOutlined } from "@ant-design/icons";
import { NavBar, Tag } from "antd-mobile";
import { Children, createElement, isValidElement, useId, useState, type ReactNode } from "react";

import { HelpPopover } from "./HelpPopover";
import { MobileActionMenu, type MobilePageAction } from "./MobilePageActions";
import { ResponsiveButton } from "./ResponsiveButton";

export type LowFrequencyAction = Omit<MobilePageAction, "onClick"> & {
  onClick: () => void;
};

export type CommandBarContent = {
  title?: ReactNode;
  description?: ReactNode;
  titleSize?: "page" | "section";
  titleLevel?: 1 | 2 | 3 | 4 | 5;
  context?: ReactNode;
  actions?: ReactNode;
  primaryAction?: ReactNode;
  lowFrequencyActions?: LowFrequencyAction[];
  selection?: { count: number; onClear: () => void; pending?: boolean; description?: string; pendingText?: string };
  ariaLabel?: string;
};

type Props = CommandBarContent & {
  clearAction: LowFrequencyAction | null;
};

export function MobileCommandBar({
  ariaLabel,
  title,
  titleLevel,
  titleSize,
  description,
  context,
  selection,
  clearAction,
  actions,
  primaryAction,
  lowFrequencyActions = [],
}: Props) {
  const extra = lowFrequencyActions[0];
  return (
    <>
      {title ? (
        <NavBar
          back={null}
          className="mobile-command-title"
          right={
            description ? (
              <HelpPopover label={`${typeof title === "string" ? title : ariaLabel}说明`}>{description}</HelpPopover>
            ) : null
          }
        >
          {createElement(
            `h${titleLevel}`,
            {
              className: `mobile-command-heading app-command-bar-title app-command-bar-title-${titleSize}`,
            },
            title,
          )}
        </NavBar>
      ) : null}
      {context || selection ? (
        <div className="mobile-command-context">
          {context}
          {selection && (
            <span className="mobile-command-selected" aria-live="polite">
              {selection.count > 0 && (
                <>
                  <Tag className="mobile-command-tag" fill="outline" color="primary">
                    已选 {selection.count} 项
                  </Tag>
                  {selection.description}
                </>
              )}
              {selection.pending && (selection.pendingText || "正在处理…")}
            </span>
          )}
        </div>
      ) : null}
      <div className="app-command-bar-actions mobile-command-actions">
        {clearAction && (
          <ResponsiveButton icon={clearAction.icon} disabled={clearAction.disabled} onClick={clearAction.onClick}>
            {clearAction.label}
          </ResponsiveButton>
        )}
        {actions}
        {lowFrequencyActions.length > 1 ? (
          <MobileActionMenu label={`${ariaLabel}更多操作`} actions={lowFrequencyActions} />
        ) : extra ? (
          <ResponsiveButton
            danger={extra.danger}
            disabled={extra.disabled}
            icon={extra.icon}
            loading={extra.loading}
            onClick={extra.onClick}
          >
            {extra.label}
          </ResponsiveButton>
        ) : null}
        {primaryAction}
      </div>
    </>
  );
}

// Keep the same fields mounted during a rotation or a fold. Result chips,
// single controls and active column filters remain visible without a toggle.
export function CommandFilters({ mobile, label, children }: { mobile: boolean; label: string; children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const id = useId();
  const canFold =
    mobile &&
    isValidElement<{ children?: ReactNode; layout?: string }>(children) &&
    (children.type === "div" || children.props.layout === "vertical") &&
    Children.toArray(children.props.children).length > 1;
  return (
    <>
      {canFold && (
        <ResponsiveButton
          className="mobile-command-filter-toggle"
          icon={<FilterOutlined aria-hidden />}
          aria-controls={id}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
          type="text"
        >
          筛选条件 {collapsed ? <DownOutlined aria-hidden /> : <UpOutlined aria-hidden />}
        </ResponsiveButton>
      )}
      <div
        className="app-command-bar-filters mobile-command-fields"
        role="group"
        aria-label={label}
        id={id}
        hidden={canFold && collapsed}
      >
        {children}
      </div>
    </>
  );
}
