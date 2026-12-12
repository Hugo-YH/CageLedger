import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { Alert, Card, Flex, Form, Typography, type InputRef } from "antd";
import { Card as MobileCard, Form as MobileForm, SafeArea } from "antd-mobile";
import { useEffect, useRef, useState } from "react";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

import { ApiError } from "../../api/client";
import { useLogin } from "../../api/session";
import { APP_VERSION } from "../../version";
import { PROJECT_METADATA } from "../project-home/projectMetadata";

type Credentials = { username: string; password: string };
const usernameRules = [{ required: true, whitespace: true, message: "请输入用户名" }];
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
        aria-busy={login.isPending}
        block
        htmlType="submit"
        loading={login.isPending}
        type="primary"
      >
        {login.isPending ? "正在登录" : "登录"}
      </Button>
    </>
  );
  const shared = {
    initialValues: draft,
    onValuesChange: (_: unknown, values: Credentials) => {
      setDraft(values);
      if (message) setMessage("");
    },
    onFinish: submit,
  };
  const Panel = mobile ? MobileCard : Card;
  return (
    <main className="login-page" aria-label="系统登录">
      <Panel className="login-card">
        {mobile && <SafeArea position="top" />}
        <div className="brand login-brand">
          <div className="brand-mark">
            <img src="/cageledger-icon.svg" alt="" />
          </div>
          <div>
            {mobile ? (
              <strong>{PROJECT_METADATA.name}</strong>
            ) : (
              <Typography.Title
                level={1}
                style={{ fontSize: "var(--text-xl)", lineHeight: "var(--leading-tight)", margin: 0 }}
              >
                登录 {PROJECT_METADATA.name}
              </Typography.Title>
            )}
            <span>{PROJECT_METADATA.productName}</span>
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
          <Form
            {...shared}
            layout="vertical"
            requiredMark={false}
            scrollToFirstError={{ focus: true, block: "nearest" }}
          >
            <Form.Item label="用户名" name="username" rules={usernameRules}>
              <Input
                ref={usernameRef}
                autoComplete="username"
                readOnly={login.isPending}
                prefix={<UserOutlined aria-hidden />}
                placeholder="请输入用户名"
              />
            </Form.Item>
            <Form.Item label="密码" name="password" rules={passwordRules}>
              <Input.Password
                autoComplete="current-password"
                readOnly={login.isPending}
                prefix={<LockOutlined aria-hidden />}
                placeholder="请输入密码"
              />
            </Form.Item>
            {actions}
          </Form>
        )}
        <footer className="version-meta login-version">
          <Flex align="center" gap={16} wrap>
            <span style={{ marginInlineEnd: "auto" }}>CageLedger {APP_VERSION}</span>
            {!mobile && (
              <>
                <Typography.Link href="/">项目主页</Typography.Link>
                <Typography.Link href={PROJECT_METADATA.docsUrl} target="_blank" rel="noreferrer">
                  使用文档
                </Typography.Link>
              </>
            )}
          </Flex>
          <small>© 2026 {PROJECT_METADATA.organization}</small>
          <small>Licensed under Apache-2.0.</small>
        </footer>
        {mobile && <SafeArea position="bottom" />}
      </Panel>
    </main>
  );
}
