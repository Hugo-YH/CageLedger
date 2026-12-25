import { useState, type FocusEventHandler } from "react";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

// Replacing an active Ant input on rotation loses its caret, selection and
// in-progress composition. Other fields can follow the viewport immediately.
export function useEditingLayout<T extends HTMLElement = HTMLInputElement>(
  onFocus?: FocusEventHandler<T>,
  onBlur?: FocusEventHandler<T>,
) {
  const mobile = useIsMobileLayout();
  const [editing, setEditing] = useState<boolean | null>(null);
  const focus: FocusEventHandler<T> = (event) => {
    setEditing(mobile);
    onFocus?.(event);
  };
  const blur: FocusEventHandler<T> = (event) => {
    setEditing(null);
    onBlur?.(event);
  };
  return { mobile: editing ?? mobile, onFocus: focus, onBlur: blur };
}
