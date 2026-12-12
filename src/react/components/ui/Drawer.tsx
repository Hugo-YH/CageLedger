import { Drawer as AntDrawer } from "antd";
import { cloneElement, useContext, useState, type ReactElement } from "react";

import { DialogActivityContext } from "../../state/dialogActivity";
import { ModalTransitionContext } from "./modalTransitionContext";
import { MobileOverlay, type AppDrawerProps } from "./MobileOverlay";
import { useOverlayLayout } from "./useOverlayLayout";

export function Drawer(props: AppDrawerProps) {
  const transition = useContext(ModalTransitionContext);
  const parentActive = useContext(DialogActivityContext);
  const open = Boolean(props.open) && (transition?.open ?? true) && parentActive;
  const { mobile, releaseLayout } = useOverlayLayout(open);
  const [retained, setRetained] = useState(props);
  if (open && retained !== props) setRetained(props);
  // Keep the last visual drawer props through Ant's close motion after the parent
  // clears a target or conditionally removes this component.
  const display = open ? props : retained;

  function afterOpenChange(nextOpen: boolean) {
    props.afterOpenChange?.(nextOpen);
    if (!nextOpen) {
      transition?.afterClose();
      setRetained(props);
      releaseLayout();
    }
  }

  if (mobile)
    return (
      <MobileOverlay
        kind="drawer"
        display={display}
        open={open}
        onShown={() => afterOpenChange(true)}
        onHidden={() => afterOpenChange(false)}
      />
    );

  return (
    <DialogActivityContext.Provider value={open}>
      <AntDrawer
        {...display}
        open={open}
        forceRender={display.forceRender || (!open && Boolean(retained.open))}
        afterOpenChange={afterOpenChange}
        drawerRender={(node) => {
          // Ant supplies its drawer container. Inert retires controls without
          // adding an extra layout wrapper, then preserves a caller's renderer.
          const container = cloneElement(node as ReactElement<{ inert?: boolean }>, { inert: !open || undefined });
          return display.drawerRender ? display.drawerRender(container) : container;
        }}
      >
        <ModalTransitionContext.Provider value={null}>{display.children}</ModalTransitionContext.Provider>
      </AntDrawer>
    </DialogActivityContext.Provider>
  );
}
