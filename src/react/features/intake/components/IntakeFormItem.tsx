import { useId } from "react";
import { Form, Typography, type FormItemProps } from "antd";
import { List } from "antd-mobile";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { HelpPopover } from "../../../components/ui/HelpPopover";

export function IntakeFormItem(props: FormItemProps & { children: React.ReactNode }) {
  const mobile = useIsMobileLayout();
  if (!mobile) return <Form.Item {...props} />;
  const { label, required, children, extra, help, tooltip } = props;
  return (
    <List.Item
      className="intake-touch-field"
      title={
        <>
          {required && (
            <span aria-hidden="true" className="intake-touch-required">
              *{" "}
            </span>
          )}
          {label}
          {typeof tooltip === "string" && <HelpPopover label={String(label) + "说明"}>{tooltip}</HelpPopover>}
        </>
      }
      description={
        <>
          {help && <span role="alert">{help}</span>}
          {extra}
        </>
      }
    >
      {children}
    </List.Item>
  );
}

export function IntakeSection({ title, children }: { title: string; children: React.ReactNode }) {
  const titleId = useId();
  return useIsMobileLayout() ? (
    <List className="intake-touch-section" header={title}>
      {children}
    </List>
  ) : (
    <section className="intake-form-section" aria-labelledby={titleId}>
      <Typography.Title id={titleId} level={5}>
        {title}
      </Typography.Title>
      {children}
    </section>
  );
}
