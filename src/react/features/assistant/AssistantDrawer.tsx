import { ArrowUpOutlined, DeleteOutlined, MessageOutlined, RobotOutlined, StopOutlined } from "@ant-design/icons";
import { Alert, Button, Flex, FloatButton, Input, Spin, Tag, Typography, theme, type GetRef } from "antd";
import { useEffect, useRef, useState } from "react";

import type {
  AssistantAction,
  AssistantAnswer,
  AssistantAskOptions,
  AssistantContext,
  AssistantDialogue,
  AssistantMessage,
  AssistantQueryResult,
  AssistantRecord,
  AssistantRoom,
  AssistantTarget,
} from "../../../contracts/assistant";
import { askAssistant } from "../../api/assistant";
import { ApiError } from "../../api/client";
import { MarkdownContent } from "../../components/MarkdownContent";
import { Drawer } from "../../components/ui/Drawer";
import { AssistantChoices } from "./AssistantChoices";
import { AssistantFeedback } from "./AssistantFeedback";
import { AssistantResults } from "./AssistantResults";

type AnsweredTurn = AssistantAnswer & {
  status: "answered";
  question: string;
  previousQuestion?: string;
  room?: AssistantRoom;
  parent: number;
  submission?: "scoped" | "standalone";
};
type Turn = AnsweredTurn | { status: "failed" | "stopped"; attempt: QueryAttempt; error?: QueryFailure };
type Submission =
  | { context: AssistantContext; action: AssistantAction; dialogue?: AssistantDialogue; turnIndex: number }
  | { turnIndex: number; clearRoom?: boolean; clarificationChoice?: string }
  | { standalone: true; clearRoom?: boolean };
type ResultFocus = { record: AssistantRecord; turnIndex: number; label: string };
type QueryAttempt = {
  question: string;
  anchor: number;
  history: AssistantMessage[];
  dialogue?: AssistantDialogue;
  context?: AssistantContext;
  action?: AssistantAction;
  room?: AssistantRoom;
  focus?: ResultFocus;
  options?: AssistantAskOptions;
  standalone?: boolean;
  scoped?: boolean;
  anchored?: boolean;
  fromDraft?: boolean;
};
type QueryFailure = { message: string; status?: number; requestId?: string };

function resultFocus(result: AssistantQueryResult, turnIndex: number, row?: number): ResultFocus | undefined {
  if (!result.reference || !result.rows.length) return undefined;
  const first = (result.page?.offset ?? 0) + 1;
  const range = row ? `第 ${first + row - 1} 条` : `第 ${first}–${first + result.rows.length - 1} 条`;
  return { record: { token: result.reference, row }, turnIndex, label: `${result.label} · ${range}` };
}

const QUESTION_LIMIT = 500;
const HISTORY_TURNS = 4;
const examples = ["查当前空笼位", "张三教授目前养了多少只动物？", "张三教授过去三个月产生多少饲养费？"];
const resultReference =
  /第\s*[\d一二两三四五六七八九十百]+\s*(?:条|行|项|张|笔)|(?:这|那|上面那|刚才那)[条行项张份笔组些页]|(?:本页|上面的结果|刚才的结果|所选记录|它们?的)/u;

function answered(turn: Turn | undefined) {
  return turn?.status === "answered" ? turn : undefined;
}

function recentQuestions(turns: Turn[], anchor: number) {
  const history: AssistantMessage[] = [];
  let index = anchor;
  while (index >= 0 && history.length < HISTORY_TURNS) {
    const turn = answered(turns[index]);
    if (!turn) break;
    if (turn.submission !== "scoped") history.unshift({ role: "user", content: turn.question });
    if (turn.submission === "standalone") break;
    index = turn.parent;
  }
  return history;
}

function queryError(error: unknown): QueryFailure {
  if (!(error instanceof ApiError)) return { message: "查询失败，请重试。" };
  const { status, requestId } = error;
  const message =
    status === 401 ? "登录已失效，请重新登录后查询。" : status === 403 ? "当前账号没有查询权限。" : error.message;
  return { message, status, requestId };
}

export function AssistantDrawer({
  mobile,
  canLocate,
  locate,
  room,
}: {
  mobile: boolean;
  canLocate: (target: AssistantTarget) => boolean;
  locate: (target: AssistantTarget) => Promise<boolean>;
  room?: AssistantRoom;
}) {
  const { token } = theme.useToken();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState<QueryAttempt>();
  const [progressLabel, setProgressLabel] = useState("");
  const [newTopic, setNewTopic] = useState(false);
  const [dismissedRoom, setDismissedRoom] = useState<AssistantRoom>();
  const [focus, setFocus] = useState<ResultFocus>();
  const [viewedPage, setViewedPage] = useState<ResultFocus>();
  const [dismissedReference, setDismissedReference] = useState<string>();
  const currentRoom = room !== dismissedRoom ? room : undefined;
  const request = useRef<{ controller: AbortController; attempt: QueryAttempt } | undefined>(undefined);
  const latestAnswer = useRef<HTMLDivElement>(null);
  const latestActivity = useRef<HTMLDivElement>(null);
  const questionInput = useRef<GetRef<typeof Input.TextArea>>(null);
  const hasProgress = Boolean(progressLabel);
  let latest = turns.length - 1;
  while (latest >= 0 && !answered(turns[latest])) latest--;
  const latestResults = answered(turns[latest])?.results.filter((result) => result.reference);
  const latestResult = latestResults?.length === 1 ? resultFocus(latestResults[0], latest) : undefined;
  const nearbyResult = viewedPage?.turnIndex === latest ? viewedPage : latestResult;
  const inputFocus =
    focus ??
    (nearbyResult?.record.token !== dismissedReference && resultReference.test(draft) ? nearbyResult : undefined);
  const shownRoom = pending ? pending.room : currentRoom;
  const shownFocus = pending ? pending.focus : newTopic ? undefined : inputFocus;

  useEffect(() => () => request.current?.controller.abort(), []);
  // Bring the first progress line into view if it wraps without scrolling on each later stage.
  useEffect(() => {
    if (!open) return;
    if (!pending && latestAnswer.current) {
      latestAnswer.current.scrollIntoView?.({ block: "start" });
    } else {
      latestActivity.current?.scrollIntoView?.({ block: "end" });
    }
  }, [open, turns, pending, hasProgress]);

  function submit(question: string, followUp?: Submission) {
    if (request.current || !question) return;
    const standalone = followUp ? "standalone" in followUp : newTopic;
    const scoped = followUp && "context" in followUp ? followUp : undefined;
    const anchored = followUp && "turnIndex" in followUp ? followUp : undefined;
    const anchor = anchored?.turnIndex ?? latest;
    const parent = answered(turns[anchor]);
    const history = standalone ? [] : recentQuestions(turns, anchor);
    const context = standalone ? undefined : (scoped?.context ?? parent?.context);
    const dialogue = standalone ? undefined : scoped ? scoped.dialogue : parent?.dialogue;
    let selectedRoom = anchored ? parent?.room : currentRoom;
    if (followUp && "clearRoom" in followUp && followUp.clearRoom) {
      setDismissedRoom(room);
      selectedRoom = undefined;
    }
    const selectedFocus = !standalone && !followUp ? inputFocus : undefined;
    const record = selectedFocus?.record;
    const arrivalContext = standalone ? undefined : parent?.arrivalContext;
    const clarificationChoice =
      anchored && "clarificationChoice" in anchored ? anchored.clarificationChoice : undefined;
    const options =
      selectedRoom || record || arrivalContext || clarificationChoice
        ? { roomId: selectedRoom?.id, record, arrivalContext, clarificationChoice }
        : undefined;
    void runAttempt({
      question,
      anchor,
      history,
      context,
      dialogue,
      action: scoped?.action,
      room: selectedRoom,
      focus: selectedFocus,
      options,
      standalone,
      scoped: Boolean(scoped),
      anchored: Boolean(anchored),
      fromDraft: !followUp,
    });
  }

  async function runAttempt(attempt: QueryAttempt) {
    if (request.current) return;
    const { question, anchor, history, context, action, dialogue, options, standalone, scoped, anchored } = attempt;
    const controller = new AbortController();
    request.current = { controller, attempt };
    setPending(attempt);
    setProgressLabel("");

    try {
      const onProgress = ({ label }: { label: string }) => {
        if (request.current?.controller === controller && !controller.signal.aborted) setProgressLabel(label);
      };
      const reply = await askAssistant(
        question,
        history,
        controller.signal,
        context,
        action,
        onProgress,
        dialogue,
        ...(options ? [options] : []),
      );
      if (controller.signal.aborted) return;
      const startsTopic =
        standalone ||
        (reply.dialogue?.transition
          ? reply.dialogue.transition === "new"
          : !scoped && reply.dialogue?.question === question && dialogue?.question !== question);
      setTurns((previous) => [
        ...previous,
        {
          ...reply,
          status: "answered",
          question,
          previousQuestion:
            !startsTopic &&
            (anchored || reply.dialogue?.transition || (dialogue && reply.dialogue?.question === dialogue.question))
              ? answered(previous[anchor])?.question
              : undefined,
          parent: startsTopic ? -1 : anchor,
          room: attempt.room,
          submission: startsTopic ? "standalone" : scoped ? "scoped" : undefined,
        },
      ]);
      setFocus(
        !startsTopic && attempt.focus && (attempt.focus.record.row || reply.clarification) ? attempt.focus : undefined,
      );
      if (attempt.fromDraft) setDraft((current) => (current.trim() === question ? "" : current));
      setNewTopic(false);
    } catch (reason) {
      if (!controller.signal.aborted) {
        const error = queryError(reason);
        setTurns((previous) => [...previous, { status: "failed", attempt, error }]);
        if (error.status === 410) setDismissedReference(attempt.focus?.record.token);
        if (error.status === 401 || error.status === 403 || error.status === 410) setFocus(undefined);
      }
    } finally {
      if (request.current?.controller === controller) {
        request.current = undefined;
        setPending(undefined);
        setProgressLabel("");
      }
    }
  }

  function stop(remember = true) {
    const active = request.current;
    if (!active) return;
    active.controller.abort();
    request.current = undefined;
    if (remember) setTurns((previous) => [...previous, { status: "stopped", attempt: active.attempt }]);
    setPending(undefined);
    setProgressLabel("");
  }

  function renewScope(attempt: QueryAttempt) {
    const source = answered(turns[attempt.focus?.turnIndex ?? attempt.anchor]);
    if (!source) return;
    const question = source.dialogue?.question ?? source.question;
    setFocus(undefined);
    void runAttempt({
      question,
      anchor: -1,
      history: [],
      room: source.room,
      options: source.room ? { roomId: source.room.id } : undefined,
      standalone: true,
    });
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
        rootClassName="assistant-drawer"
        title={
          <Flex align="center" gap={token.marginXS}>
            <RobotOutlined className="assistant-mark" aria-hidden />
            CageLedger 助手
          </Flex>
        }
        open={open}
        onClose={() => setOpen(false)}
        size={mobile ? "100%" : "min(620px, 100vw)"}
        styles={{ body: { padding: token.padding } }}
        extra={
          turns.length || draft || pending ? (
            <Flex gap={token.marginXXS} wrap>
              {turns.length > 0 ? (
                <Button
                  type="text"
                  className="assistant-topic"
                  aria-pressed={newTopic}
                  disabled={Boolean(pending)}
                  style={{ minHeight: mobile ? 44 : undefined }}
                  onClick={() => {
                    setNewTopic(!newTopic);
                    questionInput.current?.focus();
                  }}
                >
                  新话题
                </Button>
              ) : null}
              <Button
                type="text"
                aria-label="清空对话"
                title={mobile ? "清空对话" : undefined}
                icon={mobile ? <DeleteOutlined aria-hidden /> : undefined}
                style={mobile ? { minWidth: 44, minHeight: 44 } : undefined}
                onClick={() => {
                  stop(false);
                  setTurns([]);
                  setFocus(undefined);
                  setViewedPage(undefined);
                  setDismissedReference(undefined);
                  setNewTopic(false);
                  setDraft("");
                }}
              >
                {mobile ? null : "清空对话"}
              </Button>
            </Flex>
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
              {shownRoom || shownFocus ? (
                <Flex gap={token.marginXS} wrap aria-label="本次查询范围">
                  {shownRoom ? (
                    <Tag
                      closable={pending ? false : { "aria-label": "移除当前饲养间" }}
                      onClose={() => setDismissedRoom(shownRoom)}
                    >
                      当前饲养间 · {shownRoom.name}
                    </Tag>
                  ) : null}
                  {shownFocus ? (
                    <Tag
                      closable={pending ? false : { "aria-label": "移除结果引用" }}
                      onClose={() => {
                        setDismissedReference(shownFocus.record.token);
                        setFocus(undefined);
                      }}
                    >
                      {shownFocus.label}
                    </Tag>
                  ) : null}
                </Flex>
              ) : null}
              <div className="assistant-composer">
                <Input.TextArea
                  variant="borderless"
                  ref={questionInput}
                  aria-label="业务查询问题"
                  autoSize={{ minRows: 1, maxRows: mobile ? 3 : 5 }}
                  maxLength={QUESTION_LIMIT}
                  value={draft}
                  disabled={Boolean(pending)}
                  placeholder={newTopic ? "输入新话题" : "输入业务查询问题"}
                  style={{ fontSize: mobile ? token.fontSizeLG : undefined }}
                  onChange={(event) => setDraft(event.target.value)}
                  onPressEnter={(event) => {
                    if (event.nativeEvent.isComposing || event.shiftKey) return;
                    event.preventDefault();
                    void submit(draft.trim());
                  }}
                />
                {pending ? (
                  <Button
                    aria-label="停止查询"
                    icon={<StopOutlined aria-hidden />}
                    style={{ minHeight: mobile ? 44 : undefined }}
                    onClick={() => stop()}
                  >
                    停止
                  </Button>
                ) : (
                  <Button
                    type="primary"
                    htmlType="submit"
                    icon={<ArrowUpOutlined aria-hidden />}
                    style={{ minHeight: mobile ? 44 : undefined }}
                    disabled={!draft.trim()}
                  >
                    查询
                  </Button>
                )}
              </div>
            </Flex>
          </form>
        }
      >
        {!turns.length && !pending ? (
          <Flex vertical gap={token.marginXS} align="start" className="assistant-prompts">
            <Typography.Text strong>可以这样问</Typography.Text>
            {(currentRoom
              ? ["这里还有几个空笼位？", "这里这周会到多少动物？", "这里有哪些待进驻任务？"]
              : examples
            ).map((example) => (
              <Button
                key={example}
                icon={<MessageOutlined aria-hidden />}
                onClick={() => {
                  setDraft(example);
                  questionInput.current?.focus();
                }}
              >
                {example}
              </Button>
            ))}
          </Flex>
        ) : null}
        <Flex vertical gap={token.marginMD} role="log" aria-label="查询对话">
          {turns.map((turn, index) => {
            if (turn.status !== "answered") {
              const { attempt, error } = turn;
              const status = error?.status;
              const canRetry = status === undefined || status === 200 || status === 429 || status >= 500;
              const canRenew = status === 410 && Boolean(answered(turns[attempt.focus?.turnIndex ?? attempt.anchor]));
              return (
                <Flex key={index} vertical gap={token.marginXS}>
                  <div className="assistant-question">
                    {attempt.room ? <Tag>{attempt.room.name}</Tag> : null}
                    {attempt.question}
                  </div>
                  {error ? (
                    <Alert
                      role="alert"
                      type="error"
                      title={error.message}
                      description={error.requestId ? `查询编号 ${error.requestId}` : undefined}
                      showIcon
                    />
                  ) : (
                    <Typography.Text type="secondary">已停止查询。</Typography.Text>
                  )}
                  {canRetry || canRenew ? (
                    <Flex>
                      <Button
                        size="small"
                        style={{ minHeight: mobile ? 44 : undefined }}
                        disabled={Boolean(pending)}
                        onClick={() => (canRenew ? renewScope(attempt) : void runAttempt(attempt))}
                      >
                        {canRenew ? "重新查询原问题" : "重试这轮查询"}
                      </Button>
                    </Flex>
                  ) : null}
                </Flex>
              );
            }
            const {
              question,
              room: askedRoom,
              answer,
              textFormat,
              clarification,
              summary,
              evidence,
              results,
              context,
              dialogue,
              followUps,
              previousQuestion,
            } = turn;
            return (
              <Flex key={index} vertical gap={token.marginSM}>
                <div className="assistant-question">
                  {askedRoom ? <Tag>{askedRoom.name}</Tag> : null}
                  {question}
                </div>
                <Flex ref={index === turns.length - 1 ? latestAnswer : undefined} vertical gap={token.marginSM}>
                  {answer && !summary && !clarification ? (
                    <div className={evidence ? "assistant-conclusion" : undefined}>
                      <MarkdownContent tableLabel="回答表格" plainText={textFormat !== "markdown"}>
                        {answer}
                      </MarkdownContent>
                    </div>
                  ) : null}
                  <AssistantResults
                    results={results}
                    summary={summary}
                    evidence={evidence}
                    hasMessage={Boolean(answer || clarification)}
                    mobile={mobile}
                    canLocate={canLocate}
                    locate={findRecord}
                    onReference={
                      pending
                        ? undefined
                        : (result, row) => {
                            const selected = resultFocus(result, index, row);
                            if (row) {
                              setFocus(selected);
                              setNewTopic(false);
                              questionInput.current?.focus();
                            } else {
                              setViewedPage(selected);
                              if (focus?.turnIndex === index) setFocus(undefined);
                            }
                          }
                    }
                  />
                  <AssistantChoices
                    clarification={
                      clarification && !clarification.options && dialogue?.pending?.options
                        ? { ...clarification, options: dialogue.pending.options }
                        : clarification
                    }
                    textFormat={textFormat}
                    followUps={followUps?.filter((choice) => "question" in choice || context)}
                    mobile={mobile}
                    pending={Boolean(pending)}
                    onChoose={(choice) => {
                      if ("clarificationChoice" in choice) {
                        submit(choice.label, { turnIndex: index, clarificationChoice: choice.clarificationChoice });
                      } else if ("question" in choice) {
                        void submit(
                          choice.question,
                          choice.continuesPrevious
                            ? { turnIndex: index, clearRoom: choice.clearRoom }
                            : { standalone: true, clearRoom: choice.clearRoom },
                        );
                      } else if (context)
                        void submit(choice.label, { context, action: choice.action, dialogue, turnIndex: index });
                    }}
                  />
                  <AssistantFeedback turn={turn} previousQuestion={previousQuestion} />
                </Flex>
              </Flex>
            );
          })}
          {pending ? (
            <Flex vertical gap={token.marginXS}>
              <div className="assistant-question">{pending.question}</div>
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
          <div ref={latestActivity} />
        </Flex>
      </Drawer>
    </>
  );
}
