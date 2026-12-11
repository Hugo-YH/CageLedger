import type { ReactNode } from "react";

export function BillingPreviewTitle({
  title,
  status,
  context,
  actions,
  actionLabel,
}: {
  title: string;
  status?: ReactNode;
  context?: ReactNode;
  actions: ReactNode;
  actionLabel: string;
}) {
  // Ant names the dialog from its title slot. Keep the slot's name limited to the visible title.
  return (
    <div className="billing-preview-header" data-ui="billing-preview-header" role="group" aria-label={title}>
      <div className="billing-preview-title-line">
        <span>{title}</span>
        {status}
      </div>
      <div className="billing-preview-actions" role="group" aria-label={actionLabel}>
        {actions}
      </div>
      {context}
    </div>
  );
}
