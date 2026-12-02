import { RobotOutlined, SendOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Flex, FloatButton, Input, Spin, Typography, theme } from "antd";
import { useEffect, useRef, useState } from "react";

import type {
  AssistantAction,
  AssistantAnswer,
  AssistantClarification,
  AssistantContext,
  AssistantDialogue,
  AssistantFollowUp,
  AssistantMessage,
  AssistantTarget,
} from "../../../contracts/assistant";
import { askAssistant } from "../../api/assistant";
import { ApiError } from "../../api/client";
import { Drawer } from "../../components/ui/Drawer";
import { AssistantFeedback } from "./AssistantFeedback";
import { AssistantResults } from "./AssistantResults";

type Turn = AssistantAnswer & { question: string; submission?: "scoped" | "standalone" };
type Submission =
  { context: AssistantContext; action: AssistantAction; dialogue?: AssistantDialogue } | { standalone: true };

const QUESTION_LIMIT = 500;
const HISTORY_TURNS = 4;
const examples = ["查当前空笼位", "张三教授目前养了多少只动物？", "张三教授过去三个月产生多少饲养费？"];

function recentQuestions(turns: Turn[]) {
  const history: AssistantMessage[] = [];
  for (let index = turns.length - 1; index >= 0 && history.length < HISTORY_TURNS; index -= 1) {
    const turn = turns[index];
    if (turn.submission !== "scoped") history.unshift({ role: "user", content: turn.question });
    if (turn.submission === "standalone") break;
  }
  return history;
}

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
  const [progressLabel, setProgressLabel] = useState("");
  const [error, setError] = useState("");
  const request = useRef<AbortController | undefined>(undefined);
  const latestAnswer = useRef<HTMLDivElement>(null);
  const latestActivity = useRef<HTMLDivElement>(null);
  const hasProgress = Boolean(progressLabel);

  useEffect(() => () => request.current?.abort(), []);
  // Bring the first progress line into view if it wraps without scrolling on each later stage.
  useEffect(() => {
    if (!open) return;
    if (!pending && !error && latestAnswer.current) {
      latestAnswer.current.scrollIntoView?.({ block: "start" });
    } else {
      latestActivity.current?.scrollIntoView?.({ block: "end" });
    }
  }, [open, turns, pending, error, hasProgress]);

  async function submit(question: string, followUp?: Submission) {
    if (request.current || !question) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(question);
    setProgressLabel("");
    setError("");
    const standalone = followUp && "standalone" in followUp;
    const scoped = followUp && "context" in followUp ? followUp : undefined;
    const history = standalone ? [] : recentQuestions(turns);
    const context = standalone ? undefined : (scoped?.context ?? turns.at(-1)?.context);
    const dialogue = standalone ? undefined : scoped ? scoped.dialogue : turns.at(-1)?.dialogue;

    try {
      const onProgress = ({ label }: { label: string }) => {
        if (request.current === controller && !controller.signal.aborted) setProgressLabel(label);
      };
      const reply = await askAssistant(
        question,
        history,
        controller.signal,
        context,
        scoped?.action,
        onProgress,
        dialogue,
      );
      if (controller.signal.aborted) return;
      const startsTopic =
        standalone || (!scoped && reply.dialogue?.question === question && dialogue?.question !== question);
      setTurns((previous) => [
        ...previous,
        { ...reply, question, submission: startsTopic ? "standalone" : scoped ? "scoped" : undefined },
      ]);
      if (!followUp) setDraft("");
    } catch (reason) {
      if (!controller.signal.aborted) setError(queryError(reason));
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setPending("");
        setProgressLabel("");
      }
    }
  }

  function stop() {
    request.current?.abort();
    request.current = undefined;
    setPending("");
    setProgressLabel("");
  }

  async function findRecord(target: AssistantTarget) {
    if (await locate(target)) setOpen(false);
  }

  return (
    <>
      <FloatButton
        aria-label="打开 CageLedger 助手"
        className="ant-workspace-assistant-trigger"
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
              void submit(draft.trim());
            }}
          >
            <Flex vertical gap={token.marginXS} style={{ paddingBlockEnd: "env(safe-area-inset-bottom)" }}>
              <Input.TextArea
                aria-label="业务查询问题"
                autoSize={{ minRows: mobile ? 1 : 2, maxRows: mobile ? 3 : 5 }}
                maxLength={QUESTION_LIMIT}
                value={draft}
                disabled={Boolean(pending)}
                placeholder="输入业务查询问题"
                style={{ fontSize: mobile ? token.fontSizeLG : undefined, minHeight: mobile ? 40 : undefined }}
                onChange={(event) => setDraft(event.target.value)}
                onPressEnter={(event) => {
                  if (event.nativeEvent.isComposing || event.shiftKey) return;
                  event.preventDefault();
                  void submit(draft.trim());
                }}
              />
              <Flex justify="end">
                {pending ? (
                  <Button aria-label="停止查询" style={{ minHeight: mobile ? 44 : undefined }} onClick={stop}>
                    停止
                  </Button>
                ) : (
                  <Button
                    type="primary"
                    htmlType="submit"
                    icon={<SendOutlined aria-hidden />}
                    style={{ minHeight: mobile ? 44 : undefined }}
                    disabled={!draft.trim()}
                  >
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
          {turns.map(
            ({ question, requestId, answer, clarification, summary, results, context, dialogue, followUps }, index) => (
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
                  {question}
                </Typography.Text>
                <Flex ref={index === turns.length - 1 ? latestAnswer : undefined} vertical gap={token.marginSM}>
                  {answer && !summary && !clarification ? (
                    <Typography.Text style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                      {answer}
                    </Typography.Text>
                  ) : null}
                  <AssistantResults
                    results={results}
                    summary={summary}
                    hasMessage={Boolean(answer || clarification)}
                    mobile={mobile}
                    canLocate={canLocate}
                    locate={findRecord}
                  />
                  <AssistantChoices
                    clarification={clarification}
                    followUps={followUps?.filter((choice) => "question" in choice || context)}
                    mobile={mobile}
                    pending={Boolean(pending)}
                    onChoose={(choice) => {
                      if ("question" in choice) void submit(choice.question, { standalone: true });
                      else if (context) void submit(choice.label, { context, action: choice.action, dialogue });
                    }}
                  />
                  <AssistantFeedback requestId={requestId} />
                </Flex>
              </Flex>
            ),
          )}
          {pending ? (
            <Flex vertical gap={token.marginXS}>
              <Typography.Text strong style={{ textAlign: "end", overflowWrap: "anywhere" }}>
                {pending}
              </Typography.Text>
              <Flex vertical gap={token.marginXXS} role="status">
                <Flex align="center" gap={token.marginXS}>
                  <Spin size="small" aria-hidden />
                  <Typography.Title level={5} style={{ margin: 0 }}>
                    正在查询
                  </Typography.Title>
                </Flex>
                <Typography.Text
                  aria-hidden={!hasProgress}
                  type="secondary"
                  style={{ minBlockSize: token.fontSize * token.lineHeight, overflowWrap: "anywhere" }}
                >
                  {progressLabel}
                </Typography.Text>
              </Flex>
            </Flex>
          ) : null}
          {error ? <Alert role="alert" type="error" title={error} showIcon /> : null}
          <div ref={latestActivity} />
        </Flex>
      </Drawer>
    </>
  );
}

function AssistantChoices({
  clarification,
  followUps,
  mobile,
  pending,
  onChoose,
}: {
  clarification?: AssistantClarification;
  followUps?: AssistantFollowUp[];
  mobile: boolean;
  pending: boolean;
  onChoose: (choice: AssistantFollowUp) => void;
}) {
  const { token } = theme.useToken();
  const options = followUps?.length ? (
    <Flex role="group" aria-label={clarification?.title ?? "继续查询"} wrap gap={token.marginXS}>
      {followUps.map((choice, index) => (
        <Button
          key={index}
          disabled={pending}
          style={{
            minHeight: mobile ? 44 : undefined,
            height: "auto",
            whiteSpace: "normal",
            overflowWrap: "anywhere",
            maxWidth: "100%",
          }}
          onClick={() => onChoose(choice)}
        >
          {choice.label}
        </Button>
      ))}
    </Flex>
  ) : null;

  if (!clarification) return options;

  return (
    <Card size="small" style={{ minWidth: 0 }}>
      <Flex vertical gap={token.marginXS}>
        <Typography.Title level={4} style={{ margin: 0, overflowWrap: "anywhere" }}>
          {clarification.title}
        </Typography.Title>
        {clarification.description ? (
          <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>
            {clarification.description}
          </Typography.Text>
        ) : null}
        {options}
      </Flex>
    </Card>
  );
}
