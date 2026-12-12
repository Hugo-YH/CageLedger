import { Modal as AntModal } from "antd";
import { cloneElement, useContext, useState, type ReactElement } from "react";

import { DialogActivityContext } from "../../state/dialogActivity";
import { ModalTransitionContext } from "./modalTransitionContext";
import { MobileOverlay, type AppModalProps } from "./MobileOverlay";
import { useOverlayLayout } from "./useOverlayLayout";

export function Modal(props: AppModalProps) {
  const transition = useContext(ModalTransitionContext);
  const parentActive = useContext(DialogActivityContext);
  const open = Boolean(props.open) && (transition?.open ?? true) && parentActive;
  const { mobile, releaseLayout } = useOverlayLayout(open);
  const [retained, setRetained] = useState(props);
  if (open && retained !== props) setRetained(props);
  // Closing often clears the target and draft in the parent. Keep the last visual
  // props until Ant finishes leaving, without postponing the business callback.
  const display = open ? props : retained;

  function afterClose() {
    props.afterClose?.();
    transition?.afterClose();
    setRetained(props);
    releaseLayout();
  }

  if (mobile)
    return (
      <MobileOverlay
        kind="modal"
        display={display}
        open={open}
        onShown={() => props.afterOpenChange?.(true)}
        onHidden={() => {
          props.afterOpenChange?.(false);
          afterClose();
        }}
      />
    );

  return (
    <DialogActivityContext.Provider value={open}>
      <AntModal
        {...display}
        open={open}
        forceRender={display.forceRender || (!open && Boolean(retained.open))}
        afterClose={afterClose}
        afterOpenChange={props.afterOpenChange}
        modalRender={(node) => {
          // Ant supplies its container element. Inert keeps retiring controls out
          // of both pointer and keyboard interaction without adding a layout box.
          const container = cloneElement(node as ReactElement<{ inert?: boolean }>, { inert: !open || undefined });
          return display.modalRender ? display.modalRender(container) : container;
        }}
      >
        <ModalTransitionContext.Provider value={null}>{display.children}</ModalTransitionContext.Provider>
      </AntModal>
    </DialogActivityContext.Provider>
  );
}
