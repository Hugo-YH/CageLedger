import type { ReactNode } from "react";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";

export function WorkflowRowActions({
  primary,
  revoke,
  lock,
}: {
  primary: ReactNode;
  revoke?: ReactNode;
  lock?: ReactNode;
}) {
  return (
    <div className="workflow-row-actions" data-lock-slot={Boolean(lock)}>
      <span className="workflow-row-action-slot">{primary}</span>
      <span aria-hidden={!revoke} className="workflow-row-action-slot">
        {revoke}
      </span>
      <span aria-hidden={!lock} className="workflow-row-action-slot">
        {lock}
      </span>
    </div>
  );
}

export function WorkflowViewButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      color="blue"
      variant="filled"
      onClick={(event) => {
        // Safari does not focus buttons on pointer click; Modal needs an explicit return target.
        event.currentTarget.focus({ preventScroll: true });
        onClick();
      }}
    >
      查看
    </Button>
  );
}
