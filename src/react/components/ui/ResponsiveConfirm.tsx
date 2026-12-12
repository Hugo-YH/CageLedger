import { Popconfirm, type PopconfirmProps, type ButtonProps } from "antd";
import { cloneElement, type ReactElement, useRef, useState } from "react";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { Modal } from "./Modal";

type Props = Omit<PopconfirmProps, "children" | "onConfirm" | "title" | "description"> & {
  children: ReactElement<ButtonProps>;
  title: React.ReactNode;
  description?: React.ReactNode;
  onConfirm: () => unknown;
};

export function ResponsiveConfirm(props: Props) {
  const mobile = useIsMobileLayout();
  if (!mobile) return <Popconfirm {...props} />;
  return <PhoneConfirm {...props} />;
}

function PhoneConfirm({ title, description, children, disabled, okText, cancelText, okButtonProps, onConfirm }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const blocked = Boolean(disabled || children.props.disabled || children.props.loading);
  async function confirm() {
    if (blocked || pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await onConfirm();
      setOpen(false);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      {cloneElement(children, {
        onClick: (e) => {
          children.props.onClick?.(e);
          if (!e.defaultPrevented && !blocked) {
            setFailed(false);
            setOpen(true);
          }
        },
      })}
      <Modal
        open={open}
        title={title}
        width={360}
        confirmLoading={busy}
        okButtonProps={{ ...okButtonProps, disabled: blocked || busy }}
        cancelButtonProps={{ disabled: busy }}
        okText={okText}
        cancelText={cancelText}
        keyboard={!busy}
        mask={{ closable: !busy }}
        closable={!busy}
        onOk={() => void confirm()}
        onCancel={() => {
          if (!pending.current) setOpen(false);
        }}
      >
        {description}
        {failed && <div role="alert">操作未完成，请核对当前状态后再试。</div>}
      </Modal>
    </>
  );
}
