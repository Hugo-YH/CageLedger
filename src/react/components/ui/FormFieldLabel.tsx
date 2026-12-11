import type { ReactNode } from "react";
import { HelpPopover } from "./HelpPopover";

export function FormFieldLabel({
  label,
  help,
  helpLabel = `${label}说明`,
}: {
  label: string;
  help: ReactNode;
  helpLabel?: string;
}) {
  return (
    <span className="app-form-field-label">
      <span>{label}</span>
      <HelpPopover label={helpLabel} inFieldLabel>
        {help}
      </HelpPopover>
    </span>
  );
}
