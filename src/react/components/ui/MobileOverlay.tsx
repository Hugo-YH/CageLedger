import { CloseOutlined } from "@ant-design/icons";
import type { DrawerProps, ModalProps } from "antd";
import { Button, Dialog, Popup, Skeleton } from "antd-mobile";
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { DialogActivityContext } from "../../state/dialogActivity";
import { activateMobilePanel } from "./mobileOverlayFocus";
import { ModalTransitionContext } from "./modalTransitionContext";

// Mobile back and mask dismissal have no Ant mouse event. All application
// dismissal callbacks are commands and receive no fabricated DOM event.
export type AppModalProps = Omit<ModalProps, "onCancel"> & { onCancel?: () => void; "aria-label"?: string };
export type AppDrawerProps = Omit<DrawerProps, "onClose"> & { onClose?: () => void };
type MobileProps = ({ kind: "modal"; display: AppModalProps } | { kind: "drawer"; display: AppDrawerProps }) & {
  open: boolean;
  onShown: () => void;
  onHidden: () => void;
};

const FooterContext = createContext<AppModalProps>({});

function saving(props: AppModalProps) {
  return Boolean(props.confirmLoading || props.okButtonProps?.loading);
}

function OkBtn() {
  const props = useContext(FooterContext);
  const opts = props.okButtonProps;
  return (
    <Button
      color={opts?.danger ? "danger" : "primary"}
      aria-label={opts?.["aria-label"]}
      aria-busy={saving(props)}
      disabled={opts?.disabled}
      loading={saving(props)}
      loadingText="处理中"
      onClick={props.onOk}
    >
      {props.okText ?? "确定"}
    </Button>
  );
}

function CancelBtn() {
  const props = useContext(FooterContext);
  const opts = props.cancelButtonProps;
  return (
    <Button
      color={opts?.danger ? "danger" : "default"}
      aria-label={opts?.["aria-label"]}
      disabled={opts?.disabled || saving(props)}
      onClick={props.onCancel}
    >
      {props.cancelText ?? "取消"}
    </Button>
  );
}

function modalFooter(props: AppModalProps) {
  const fallback = (
    <>
      <CancelBtn />
      <OkBtn />
    </>
  );
  const footer = props.footer;
  if (footer !== undefined && typeof footer !== "function") return footer;
  return (
    <FooterContext.Provider value={props}>
      {footer ? footer(fallback, { CancelBtn, OkBtn }) : fallback}
    </FooterContext.Provider>
  );
}

function compactDialog(props: MobileProps) {
  if (props.kind === "modal" && props.display.rootClassName?.split(" ").includes("confirm-dialog")) return true;
  return (
    props.kind === "modal" &&
    typeof props.display.title === "string" &&
    Boolean(props.display.onOk) &&
    props.display.footer === undefined &&
    (props.display.width === undefined || (typeof props.display.width === "number" && props.display.width <= 560))
  );
}

export function MobileOverlay(props: MobileProps) {
  const { display, open, kind, onShown, onHidden } = props;
  const { title, mask, closable } = display;
  const [compact] = useState(() => compactDialog(props));
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const [entered, setEntered] = useState(false);
  const titleId = useId();
  const modal = props.kind === "modal" ? props.display : null;
  const drawer = props.kind === "drawer" ? props.display : null;
  const disabled = Boolean((modal && saving(modal)) || (typeof closable === "object" && closable?.disabled));
  const canCloseMask = mask !== false && (typeof mask !== "object" || mask.closable !== false);
  const close = modal?.onCancel ?? drawer?.onClose;
  const back = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    back.current = open && !disabled && display.keyboard !== false ? close : undefined;
  }, [open, disabled, display.keyboard, close]);
  useLayoutEffect(() => {
    if (!panel || !open) return;
    return activateMobilePanel(panel, () => back.current?.());
  }, [panel, open]);
  // A newly mounted Popup starts at its target position. Begin closed so the
  // official spring also runs its afterShow callback for conditional dialogs.
  useLayoutEffect(() => {
    setEntered(true);
  }, []);

  const footer = modal ? modalFooter(modal) : drawer?.footer;
  // ModalShell supplies its own visible heading and an explicit accessible
  // name. Its desktop-only title must not create a second, clipped scrollport.
  const sheet = Boolean(
    modal?.["aria-label"] &&
    display.rootClassName?.split(" ").includes("app-modal-root") &&
    closable === false &&
    !footer,
  );
  const prefix = kind === "drawer" ? "ant-drawer" : "ant-modal";
  const bodyStyle = typeof display.styles === "object" ? display.styles.body : undefined;
  const classNames = typeof display.classNames === "object" ? display.classNames : undefined;
  const panelNode = (
    <div
      ref={setPanel}
      role={compact ? undefined : "dialog"}
      aria-modal={compact ? undefined : true}
      aria-label={!compact ? display["aria-label"] : undefined}
      aria-labelledby={!compact && title && !display["aria-label"] ? titleId : undefined}
      tabIndex={-1}
      inert={!open || undefined}
      className={`cl-mobile-panel ${display.className ?? ""}`.trim()}
      data-kind={kind}
      data-shell={sheet || undefined}
    >
      {!sheet && (title || drawer?.extra || closable !== false) && (
        <div className={`cl-mobile-panel-header ${prefix}-header`}>
          <div id={titleId} className="cl-mobile-panel-heading">
            {title}
          </div>
          {drawer?.extra}
          {closable !== false && (
            <Button className="cl-mobile-panel-close" aria-label="关闭" fill="none" disabled={disabled} onClick={close}>
              <CloseOutlined aria-hidden />
            </Button>
          )}
        </div>
      )}
      <div className={`cl-mobile-panel-body ${prefix}-body ${classNames?.body ?? ""}`.trim()} style={bodyStyle}>
        {display.loading ? (
          <div aria-label="正在加载" aria-busy="true" role="status">
            <Skeleton.Paragraph animated lineCount={4} />
          </div>
        ) : (
          display.children
        )}
      </div>
      {footer && <div className={`cl-mobile-panel-footer ${prefix}-footer`}>{footer}</div>}
    </div>
  );
  const render = modal?.modalRender ?? drawer?.drawerRender;
  const contents: ReactNode = (
    <ModalTransitionContext.Provider value={null}>
      {render ? render(panelNode) : panelNode}
    </ModalTransitionContext.Provider>
  );
  const common = {
    visible: open && entered,
    getContainer: () => document.body,
    className: `cl-mobile-overlay ${display.rootClassName ?? ""}`.trim(),
    closeOnMaskClick: open && !disabled && canCloseMask,
    onClose: close,
    disableBodyScroll: true,
    destroyOnClose: display.destroyOnHidden,
    forceRender: display.forceRender,
    afterShow: onShown,
    afterClose: onHidden,
  };
  return (
    <DialogActivityContext.Provider value={open}>
      {compact ? (
        <Dialog
          {...common}
          aria-label={display["aria-label"] || (typeof title === "string" && title.trim()) || "确认操作"}
          content={contents}
        />
      ) : (
        <Popup {...common} position="bottom" mask={mask !== false} closeOnSwipe={false} bodyClassName="cl-mobile-sheet">
          {contents}
        </Popup>
      )}
    </DialogActivityContext.Provider>
  );
}
