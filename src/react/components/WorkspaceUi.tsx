import { ColumnSettings } from "./ui/ColumnSettings";
import type { ListPresentation } from "./ui/useListPresentation";
import { ResponsivePagination as Pagination } from "./ui/ResponsivePagination";
import { ActionIcon } from "./ui/ActionIcon";
import { ErrorBlock } from "antd-mobile";
import { useIsMobileLayout } from "../hooks/useIsMobileLayout";
import { ResponsiveButton as Button } from "./ui/ResponsiveButton";
import { Alert, Flex, Space, Typography } from "antd";
import { EmptyState } from "./ui/EmptyState";
import { Modal } from "./ui/Modal";
import { CloseOutlined } from "@ant-design/icons";
import { type ReactNode, useEffect, useRef } from "react";

import { ActionButton, CommandBar, type ActionButtonProps, type ActionTone } from "./ui";
import { useAsyncFormAction } from "../hooks/useAsyncFormAction";
import type { CommandBarProps } from "./ui/CommandBar";

export { PageSkeleton } from "./PageSkeleton";

export function WorkspaceToolbar({
  toolbar,
  context,
  className = "",
  ...props
}: CommandBarProps & { toolbar?: ReactNode }) {
  return props.title ||
    toolbar ||
    context ||
    props.actions ||
    props.responsiveActions?.length ||
    props.primaryAction ||
    props.lowFrequencyActions?.length ||
    props.selection ||
    props.filters ? (
    <CommandBar {...props} className={`workspace-toolbar ${className}`.trim()} context={context ?? toolbar} />
  ) : null;
}

export function PageState({ title, detail, retry }: { title: string; detail?: string; retry?: () => void }) {
  const mobile = useIsMobileLayout();
  if (mobile && retry)
    return (
      <div role="alert">
        <ErrorBlock status="default" title={title} description={detail}>
          <Button icon={<ActionIcon name="refresh" />} onClick={retry}>
            重新加载
          </Button>
        </ErrorBlock>
      </div>
    );
  if (retry) {
    return (
      <Alert
        type="error"
        showIcon
        title={title}
        description={detail}
        action={
          <Button icon={<ActionIcon name="refresh" />} onClick={retry}>
            重新加载
          </Button>
        }
      />
    );
  }
  return (
    <div className="empty-state" role="status" aria-live="polite">
      <EmptyState title={title} detail={detail && detail !== title ? detail : undefined} />
    </div>
  );
}

export function AsyncActionButton({
  pending,
  pendingLabel = "正在处理...",
  children,
  disabled,
  tone,
  ...buttonProps
}: Omit<ActionButtonProps, "children" | "tone"> & {
  pending: boolean;
  pendingLabel?: string;
  children: ReactNode;
  tone?: ActionTone;
}) {
  const { className, type = "button", ...nativeProps } = buttonProps;
  const inferredTone = className?.includes("danger")
    ? "destructive"
    : className?.includes("tertiary") || className?.includes("ghost")
      ? "tertiary"
      : className?.includes("primary") || className?.includes("flow-button")
        ? "primary"
        : "secondary";
  return (
    <ActionButton
      {...nativeProps}
      aria-busy={pending || undefined}
      disabled={disabled || pending}
      loading={pending}
      title={pending ? pendingLabel : nativeProps.title}
      tone={tone ?? inferredTone}
      type={type}
    >
      {pending ? pendingLabel : children}
    </ActionButton>
  );
}

export function ModalShell({
  ariaLabel,
  className = "",
  width = "min(1120px, calc(100vw - 32px))",
  children,
  onClose,
  afterClose,
  busy = false,
}: {
  ariaLabel: string;
  className?: string;
  width?: number | string;
  children: ReactNode;
  onClose: () => void;
  afterClose?: () => void;
  busy?: boolean;
}) {
  const shellRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      shellRef.current?.querySelector<HTMLElement>(".modal-shell-body")?.scrollTo({ top: 0 });
      shellRef.current?.querySelector<HTMLElement>("button[aria-label='关闭']")?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <Modal
      aria-label={ariaLabel}
      afterClose={afterClose}
      centered
      closable={false}
      footer={null}
      keyboard={!busy}
      mask={{ closable: !busy }}
      onCancel={() => {
        if (!busy) onClose();
      }}
      open
      rootClassName={`app-modal-root ${className}`.trim()}
      styles={{ container: { overflow: "hidden", padding: 0 }, header: { marginBottom: 0 } }}
      title={<span className="app-visually-hidden">{ariaLabel}</span>}
      width={width}
    >
      <section aria-label={ariaLabel} className={`modal-shell ${className}`.trim()} data-ui="modal" ref={shellRef}>
        {children}
      </section>
    </Modal>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = "确认",
  pending,
  danger,
  onCancel,
  onConfirm,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  pending?: boolean;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void | Promise<unknown>;
}) {
  const action = useAsyncFormAction("操作失败，请重试");
  const busy = Boolean(pending || action.pending);
  const cancel = () => {
    if (!pending && !action.isPending()) onCancel();
  };
  return (
    <ModalShell ariaLabel={title} className="confirm-dialog" busy={busy} onClose={cancel}>
      <div className="modal-shell-head">
        <h2>{title}</h2>
        <Button aria-label="关闭" disabled={busy} icon={<CloseOutlined />} type="text" onClick={cancel} />
      </div>
      <div className="modal-shell-body">
        <p>{message}</p>
        {action.error ? <Alert role="alert" showIcon title={action.error} type="error" /> : null}
      </div>
      <div className="modal-shell-actions">
        <Space>
          <Button disabled={busy} onClick={cancel}>
            取消
          </Button>
          <Button
            danger={danger}
            loading={pending || action.pending}
            type="primary"
            onClick={() => {
              if (!pending) void action.run(() => Promise.resolve(onConfirm()), onCancel);
            }}
          >
            {confirmLabel}
          </Button>
        </Space>
      </div>
    </ModalShell>
  );
}

export function Pager({
  presentation,
  page,
  pages,
  total,
  onPage,
  pageSize,
  onPageSize,
  itemLabel = "条",
}: {
  page: number;
  presentation?: ListPresentation;
  pages: number;
  total: number;
  onPage: (page: number) => void;
  pageSize?: number;
  onPageSize?: (pageSize: number) => void;
  itemLabel?: string;
}) {
  return (
    <Flex align="center" className="pager" justify="space-between" role="navigation" wrap>
      <Typography.Text type="secondary" aria-label="列表总数">
        共 {total} {itemLabel}
        {presentation && <ColumnSettings view={presentation} />}
      </Typography.Text>
      <div className="pager-scroll">
        <Pagination
          aria-label="列表分页"
          current={page}
          pageSize={pageSize || Math.max(1, Math.ceil(total / Math.max(pages, 1)))}
          pageSizeOptions={[5, 10, 20, 50, 100]}
          showSizeChanger={pageSize && onPageSize ? { "aria-label": "每页显示条数" } : false}
          total={total}
          onChange={(nextPage, nextPageSize) => {
            if (nextPageSize !== pageSize && onPageSize) onPageSize(nextPageSize);
            else onPage(nextPage);
          }}
        />
      </div>
    </Flex>
  );
}

export { formatMoney } from "./money";
export function formatDateTime(value: string | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}
