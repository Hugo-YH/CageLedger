import { RobotOutlined, SendOutlined } from "@ant-design/icons";
import { Alert, Button, Flex, FloatButton, Input, Spin, Typography, theme } from "antd";
import { useEffect, useRef, useState } from "react";

import type { AssistantAnswer, AssistantMessage, AssistantTarget } from "../../../contracts/assistant";
import { askAssistant } from "../../api/assistant";
import { ApiError } from "../../api/client";
import { Drawer } from "../../components/ui/Drawer";
import { AssistantResults } from "./AssistantResults";

type Turn = AssistantAnswer & { question: string };

const QUESTION_LIMIT = 500;
const HISTORY_TURNS = 4;
const examples = ["查当前空笼位", "张三教授目前养了多少只动物？", "张三教授过去三个月产生多少饲养费？"];

function queryError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return "登录已失效，请重新登录后查询。";
    if (error.status === 403) return "当前账号没有查询权限。";
    return error.message;
  }
  return "查询失败，请重试。";
}

export function AssistantDrawer({
  mobile,
  canLocate,
  locate,
}: {
  mobile: boolean;
  canLocate: (target: AssistantTarget) => boolean;
  locate: (target: AssistantTarget) => Promise<boolean>;
}) {
  const { token } = theme.useToken();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | undefined>(undefined);
  const latestMessage = useRef<HTMLDivElement>(null);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (open) latestMessage.current?.scrollIntoView?.({ block: "end" });
  }, [open, turns, pending, error]);

  async function submit() {
    const question = draft.trim();
    if (request.current || !question) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(question);
    setError("");
    const history = turns.slice(-HISTORY_TURNS).flatMap<AssistantMessage>((turn) => {
      const previous: AssistantMessage[] = [{ role: "user", content: turn.question }];
      if (!turn.results.length && turn.answer)
        previous.push({ role: "assistant", content: turn.answer.slice(0, QUESTION_LIMIT) });
      return previous;
    });

    try {
      const reply = await askAssistant(question, history, controller.signal);
      if (controller.signal.aborted) return;
      setTurns((previous) => [...previous, { question, ...reply }]);
      setDraft("");
    } catch (reason) {
      if (!controller.signal.aborted) setError(queryError(reason));
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setPending("");
      }
    }
  }

  function stop() {
    request.current?.abort();
    request.current = undefined;
    setPending("");
  }

  async function findRecord(target: AssistantTarget) {
    if (await locate(target)) setOpen(false);
  }

  return (
    <>
      <FloatButton
        aria-label="打开 CageLedger 助手"
        icon={<RobotOutlined aria-hidden />}
        tooltip="CageLedger 助手"
        type="primary"
        style={{ insetBlockEnd: mobile ? "calc(72px + env(safe-area-inset-bottom))" : token.marginXL }}
        onClick={() => setOpen(true)}
      />
      <Drawer
        title="CageLedger 助手"
        open={open}
        onClose={() => setOpen(false)}
        size={mobile ? "100%" : "min(620px, 100vw)"}
        styles={{ body: { padding: token.padding } }}
        extra={
          turns.length || draft || pending ? (
            <Button
              type="text"
              onClick={() => {
                stop();
                setTurns([]);
                setDraft("");
                setError("");
              }}
            >
              清空对话
            </Button>
          ) : undefined
        }
        footer={
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Flex vertical gap={token.marginXS} style={{ paddingBlockEnd: "env(safe-area-inset-bottom)" }}>
              <Input.TextArea
                aria-label="业务查询问题"
                autoSize={{ minRows: 2, maxRows: 5 }}
                maxLength={QUESTION_LIMIT}
                value={draft}
                disabled={Boolean(pending)}
                placeholder="输入业务查询问题"
                onChange={(event) => setDraft(event.target.value)}
                onPressEnter={(event) => {
                  if (event.nativeEvent.isComposing || event.shiftKey) return;
                  event.preventDefault();
                  void submit();
                }}
              />
              <Flex justify="end">
                {pending ? (
                  <Button aria-label="停止查询" onClick={stop}>
                    停止
                  </Button>
                ) : (
                  <Button type="primary" htmlType="submit" icon={<SendOutlined aria-hidden />} disabled={!draft.trim()}>
                    查询
                  </Button>
                )}
              </Flex>
            </Flex>
          </form>
        }
      >
        {!turns.length && !pending && !error ? (
          <Flex vertical gap={token.marginXS} align="start">
            <Typography.Text strong>可以这样问</Typography.Text>
            {examples.map((example) => (
              <Button key={example} type="text" onClick={() => setDraft(example)}>
                {example}
              </Button>
            ))}
          </Flex>
        ) : null}
        <Flex vertical gap={token.marginMD} role="log" aria-label="查询对话">
          {turns.map((turn, index) => (
            <Flex key={index} vertical gap={token.marginSM}>
              <Typography.Text
                strong
                style={{
                  alignSelf: "end",
                  maxWidth: "90%",
                  overflowWrap: "anywhere",
                  whiteSpace: "pre-wrap",
                  padding: token.paddingXS,
                  background: token.colorFillTertiary,
                  borderRadius: token.borderRadiusLG,
                }}
              >
                {turn.question}
              </Typography.Text>
              {turn.answer ? (
                <Typography.Text style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                  {turn.answer}
                </Typography.Text>
              ) : null}
              <AssistantResults results={turn.results} canLocate={canLocate} locate={findRecord} />
            </Flex>
          ))}
          {pending ? (
            <Flex vertical gap={token.marginXS}>
              <Typography.Text strong style={{ textAlign: "end", overflowWrap: "anywhere" }}>
                {pending}
              </Typography.Text>
              <Flex align="center" gap={token.marginXS} role="status">
                <Spin size="small" />
                <Typography.Text type="secondary">正在查询</Typography.Text>
              </Flex>
            </Flex>
          ) : null}
          {error ? <Alert role="alert" type="error" title={error} showIcon /> : null}
          <div ref={latestMessage} />
        </Flex>
      </Drawer>
    </>
  );
}
