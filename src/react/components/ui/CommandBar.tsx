import { ActionIcon } from "./ActionIcon";
import { MoreOutlined } from "@ant-design/icons";
import { Button, Dropdown, Space, Spin, Typography } from "antd";
import { useRef, type ReactNode } from "react";
import { useCommandBarSticky } from "../../hooks/useCommandBarSticky";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { HelpPopover } from "./HelpPopover";
import { MobilePageActions, type MobilePageAction } from "./MobilePageActions";
import { MobileCommandBar, CommandFilters, type CommandBarContent } from "./MobileCommandBar";

export type { LowFrequencyAction } from "./MobileCommandBar";

export type ResponsiveAction = MobilePageAction;

export type CommandBarProps = CommandBarContent & {
  filters?: ReactNode;
  responsiveActions?: ResponsiveAction[];
  className?: string;
  sticky?: boolean | "selection";
};

export function CommandBar({
  title,
  description,
  titleSize = "page",
  titleLevel = titleSize === "page" ? 2 : 3,
  context,
  filters,
  actions,
  primaryAction,
  lowFrequencyActions = [],
  responsiveActions,
  selection: selectionState,
  className = "",
  ariaLabel = "工作区操作",
  sticky = false,
}: CommandBarProps) {
  const selection = selectionState?.count || selectionState?.pending ? selectionState : undefined;
  const moreActionsRef = useRef<HTMLButtonElement>(null);
  const mobile = useIsMobileLayout();
  const usePageMenu = mobile && responsiveActions !== undefined;
  const clearAction = selection
    ? {
        key: "clear-selection",
        label: "清空选择",
        icon: <ActionIcon name="clear" />,
        disabled: !selection.count && !selection.pending,
        onClick: selection.onClear,
      }
    : null;
  const mobileActions = usePageMenu
    ? [...responsiveActions, ...(clearAction ? [clearAction] : []), ...lowFrequencyActions]
    : [];
  const inlineResponsiveActions = usePageMenu ? [] : (responsiveActions ?? []);
  const inlineMoreActions = usePageMenu ? [] : lowFrequencyActions;
  const stickyRequested = sticky === "selection" ? Boolean(selection?.count || selection?.pending) : sticky;
  const ref = useCommandBarSticky(stickyRequested);
  const filterContent = filters ? (
    <CommandFilters mobile={mobile} label={`${ariaLabel}筛选`}>
      {filters}
    </CommandFilters>
  ) : null;
  const barContent =
    title ||
    context ||
    actions ||
    primaryAction ||
    selection ||
    inlineMoreActions.length ||
    inlineResponsiveActions.length ? (
      <div
        ref={ref}
        aria-label={ariaLabel}
        className={`app-command-bar ${mobile ? "mobile-command " : ""}${className}`.trim()}
        data-ui="workspace-toolbar"
        data-selection-pending={(!mobile && selection?.pending) || undefined}
        data-title-size={title ? titleSize : undefined}
        role="group"
      >
        {mobile ? (
          <MobileCommandBar
            ariaLabel={ariaLabel}
            title={title}
            titleSize={titleSize}
            titleLevel={titleLevel}
            description={description}
            context={context}
            actions={actions}
            primaryAction={primaryAction}
            selection={selection}
            clearAction={!usePageMenu ? clearAction : null}
            lowFrequencyActions={inlineMoreActions}
          />
        ) : (
          <>
            <div className="app-command-bar-context">
              {title ? (
                <div className="app-command-bar-heading">
                  <Typography.Title
                    level={titleLevel}
                    className={`app-command-bar-title app-command-bar-title-${titleSize}`}
                  >
                    {title}
                  </Typography.Title>
                </div>
              ) : null}
              {title && description ? (
                <HelpPopover label={`${typeof title === "string" ? title : ariaLabel}说明`}>{description}</HelpPopover>
              ) : null}
              {context}
              {selection ? (
                <Typography.Text aria-live="polite" className="app-selection-count" data-selected={selection.count > 0}>
                  {selection.count > 0 &&
                    `已选 ${selection.count} 项${selection.description ? "：" + selection.description : ""}`}
                  {selection.pending && `${selection.count ? " · " : ""}${selection.pendingText || "正在处理…"}`}
                </Typography.Text>
              ) : null}
            </div>
            <Space className="app-command-bar-actions" size={8} wrap>
              {clearAction && !usePageMenu ? (
                <Button icon={clearAction.icon} disabled={clearAction.disabled} onClick={clearAction.onClick}>
                  {clearAction.label}
                </Button>
              ) : null}
              {inlineResponsiveActions.map((action) => (
                <Button
                  aria-busy={action.loading}
                  aria-pressed={action.pressed}
                  danger={action.danger}
                  disabled={action.disabled}
                  icon={action.icon}
                  key={action.key}
                  loading={action.loading}
                  onClick={(event) => action.onClick(event.currentTarget)}
                >
                  {action.label}
                </Button>
              ))}
              {actions}
              {inlineMoreActions.length === 1 ? (
                <Button
                  danger={inlineMoreActions[0].danger}
                  disabled={inlineMoreActions[0].disabled || inlineMoreActions[0].loading}
                  icon={inlineMoreActions[0].icon}
                  loading={inlineMoreActions[0].loading}
                  onClick={inlineMoreActions[0].onClick}
                >
                  {inlineMoreActions[0].label}
                </Button>
              ) : inlineMoreActions.length > 1 ? (
                <Dropdown
                  menu={{
                    items: inlineMoreActions.map((action) => ({
                      key: action.key,
                      danger: action.danger,
                      disabled: action.disabled || action.loading,
                      icon: action.loading ? <Spin size="small" /> : action.icon,
                      label: action.label,
                    })),
                    onClick: ({ key }) => {
                      moreActionsRef.current?.focus();
                      inlineMoreActions.find((action) => action.key === String(key))?.onClick();
                    },
                  }}
                  trigger={["click"]}
                >
                  <Button aria-label={`${ariaLabel}更多操作`} icon={<MoreOutlined aria-hidden />} ref={moreActionsRef}>
                    更多
                  </Button>
                </Dropdown>
              ) : null}
              {primaryAction}
            </Space>
          </>
        )}
      </div>
    ) : null;
  return (
    <>
      {title ? (
        <>
          {barContent}
          {filterContent}
        </>
      ) : (
        <>
          {filterContent}
          {barContent}
        </>
      )}
      {mobileActions.length ? <MobilePageActions actions={mobileActions} label={ariaLabel} /> : null}
    </>
  );
}
