import { ConfigProvider, Form, type FormItemProps } from "antd";
import { Form as MobileForm } from "antd-mobile";
import type { ReactNode } from "react";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";

/** The account draft and its validation live above this layout, including across rotations. */
export function SettingsForm({ children, disabled = false }: { children: ReactNode; disabled?: boolean }) {
  const mobile = useIsMobileLayout();
  if (!mobile)
    return (
      <Form disabled={disabled} className="user-fields-react" layout="vertical" requiredMark={false}>
        {children}
      </Form>
    );
  return (
    <ConfigProvider componentDisabled={disabled}>
      <MobileForm disabled={disabled} className="mobile-settings-form" layout="vertical">
        {children}
      </MobileForm>
    </ConfigProvider>
  );
}

export function SettingsField(
  props: Pick<FormItemProps, "htmlFor" | "validateStatus" | "help" | "label" | "className" | "required"> & {
    children: ReactNode;
  },
) {
  const mobile = useIsMobileLayout();
  if (!mobile) return <Form.Item {...props} />;
  // An unbound Form.Item has no native label target. Keep the label attached
  // to the same stable ID as the desktop field, and keep errors inline.
  return (
    <MobileForm.Item
      className={props.className}
      description={
        props.help && (
          <div className="mobile-settings-error" role="alert">
            {props.help}
          </div>
        )
      }
    >
      <div>
        {props.htmlFor ? (
          <label htmlFor={props.htmlFor}>
            {props.label}
            {props.required && (
              <span className="mobile-settings-error" aria-hidden>
                {" "}
                *
              </span>
            )}
          </label>
        ) : (
          <div>{props.label}</div>
        )}
        {props.children}
      </div>
    </MobileForm.Item>
  );
}
