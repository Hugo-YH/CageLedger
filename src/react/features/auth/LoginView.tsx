import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Form, type InputRef } from "antd";
import { Card as MobileCard, Form as MobileForm, SafeArea } from "antd-mobile";
import { useEffect, useRef, useState } from "react";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

import { ApiError } from "../../api/client";
import { useLogin } from "../../api/session";
import { APP_VERSION } from "../../version";

type Credentials = { username: string; password: string };
const usernameRules = [{ required: true, message: "请输入用户名" }];
const passwordRules = [{ required: true, message: "请输入密码" }];

export function LoginView() {
  const mobile = useIsMobileLayout();
  const [draft, setDraft] = useState<Credentials>({ username: "", password: "" });
  const submitting = useRef(false);
  const login = useLogin();
  const [message, setMessage] = useState("");
  const usernameRef = useRef<InputRef>(null);

  useEffect(() => {
    usernameRef.current?.focus();
  }, []);

  async function submit(values: Credentials) {
    if (submitting.current || login.isPending) return;
    submitting.current = true;
    setMessage("");
    try {
      await login.mutateAsync({
        username: values.username.trim(),
        password: values.password,
      });
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : "无法连接后端服务");
    } finally {
      submitting.current = false;
    }
  }

  const actions = (
    <>
      {message ? <Alert role="alert" className="login-error" showIcon title={message} type="error" /> : null}
      <Button
        icon={<ActionIcon name="enter" />}
        aria-label="登录"
        block
        htmlType="submit"
        loading={login.isPending}
        type="primary"
      >
        登录
      </Button>
    </>
  );
  const shared = {
    initialValues: draft,
    onValuesChange: (_: unknown, values: Credentials) => setDraft(values),
    onFinish: submit,
  };
  const Panel = mobile ? MobileCard : Card;
  return (
    <main className="login-page">
      <Panel className="login-card">
        {mobile && <SafeArea position="top" />}
        <div className="brand login-brand">
          <div className="brand-mark">
            <img src="/cageledger-icon.svg" alt="" />
          </div>
          <div>
            <strong>CageLedger</strong>
            <span>实验动物笼位管理与计费系统</span>
          </div>
        </div>
        {mobile ? (
          <MobileForm
            {...shared}
            className="mobile-login-form"
            layout="vertical"
            requiredMarkStyle="none"
            onFinishFailed={({ errorFields }) => {
              const field = errorFields[0]?.name[0];
              if (typeof field === "string") document.getElementById(field)?.focus();
            }}
            footer={actions}
          >
            <MobileForm.Item label="用户名" name="username" rules={usernameRules}>
              <Input aria-label="用户名" autoComplete="username" placeholder="请输入用户名" />
            </MobileForm.Item>
            <MobileForm.Item label="密码" name="password" rules={passwordRules}>
              <Input.Password aria-label="密码" autoComplete="current-password" placeholder="请输入密码" />
            </MobileForm.Item>
          </MobileForm>
        ) : (
          <Form {...shared} className="form" layout="vertical" requiredMark="optional">
            <Form.Item label="用户名" name="username" rules={usernameRules}>
              <Input ref={usernameRef} autoComplete="username" placeholder="请输入用户名" />
            </Form.Item>
            <Form.Item label="密码" name="password" rules={passwordRules}>
              <Input.Password autoComplete="current-password" placeholder="请输入密码" />
            </Form.Item>
            {actions}
          </Form>
        )}
        <div className="version-meta login-version">
          <span>CageLedger {APP_VERSION}</span>
          <small>中山大学中山眼科中心 · 实验动物中心</small>
          <small>© 2026 中山大学中山眼科中心 实验动物中心. Licensed under Apache-2.0.</small>
        </div>
        {mobile && <SafeArea position="bottom" />}
      </Panel>
    </main>
  );
}
