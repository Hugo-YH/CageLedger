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
  selectedBranch?: boolean;
};
type QueryFailure = { message: string; status?: number; requestId?: string };
type RecoveryDraft = { room?: AssistantRoom; notice: string };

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
const pageReference = /本页|这(?:一)?页|当前页/u;
const topicSwitch =
  /^(?:(?:我们|我想|现在)?(?:换(?:一?个|个新)|切换到(?:一个)?新)(?:话题|问题)|另(?:外)?问(?:一?个)(?:新)?问题|(?:重新|再)问(?:一?个)新问题|新话题)(?:[\s，,。:：；;！!？?]+|(?=请|帮我|现在|我想))/u;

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

function recoveryQuestions(turns: Turn[], anchor: number) {
  const questions: string[] = [];
  // The saved branch is needed here, including any choices omitted from model history.
  for (let index = anchor; index >= 0;) {
    const turn = answered(turns[index]);
    if (!turn) break;
    questions.push(turn.question);
    index = turn.parent;
  }
  return questions.reverse();
}

function startsNewTopic(question: string) {
  const switchPrefix = topicSwitch.exec(question.trim());
  if (!switchPrefix) return false;
  const rest = question.trim().slice(switchPrefix[0].length);
  return Boolean(rest) && !/^(?:它们?|他们|这些|上述|上面|刚才|这[条批张笔]|同一[批组])/u.test(rest);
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
  const [continuation, setContinuation] = useState<number>();
  const [viewedPage, setViewedPage] = useState<ResultFocus>();
  const [dismissedReference, setDismissedReference] = useState<string>();
  const [recovery, setRecovery] = useState<RecoveryDraft>();
  const currentRoom = room !== dismissedRoom ? room : undefined;
  const request = useRef<{ controller: AbortController; attempt: QueryAttempt } | undefined>(undefined);
  const latestAnswer = useRef<HTMLDivElement>(null);
  const latestActivity = useRef<HTMLDivElement>(null);
  const questionInput = useRef<GetRef<typeof Input.TextArea>>(null);
  const restoreInputFocus = useRef(false);
  const hasProgress = Boolean(progressLabel);
  let latest = turns.length - 1;
  while (latest >= 0 && !answered(turns[latest])) latest--;
  const defaultAnchor = continuation ?? latest;
  const currentResults = answered(turns[defaultAnchor])?.results.filter((result) => result.reference);
  const nearbyResult =
    viewedPage && (viewedPage.turnIndex === defaultAnchor || pageReference.test(draft))
      ? viewedPage
      : currentResults?.length === 1
        ? resultFocus(currentResults[0], defaultAnchor)
        : undefined;
  const standaloneDraft = newTopic || startsNewTopic(draft);
  const inputFocus = standaloneDraft
    ? undefined
    : (focus ??
      (nearbyResult?.record.token !== dismissedReference && resultReference.test(draft) ? nearbyResult : undefined));
  const inputAnchor = focus ? (continuation ?? focus.turnIndex) : (inputFocus?.turnIndex ?? continuation);
  const source = !standaloneDraft && inputAnchor !== undefined ? answered(turns[inputAnchor]) : undefined;
  const inputRoom = recovery ? recovery.room : source ? source.room : currentRoom;
  const shownRoom = pending ? pending.room : inputRoom;
  const shownFocus = pending ? pending.focus : inputFocus;
  const shownContinuation = pending ? pending.selectedBranch && answered(turns[pending.anchor]) : source;
  const lastTurn = turns.at(-1);
  const expiredDraft =
    !standaloneDraft &&
    lastTurn?.status === "failed" &&
    lastTurn.error?.status === 410 &&
    lastTurn.attempt.question === draft.trim() &&
    lastTurn.attempt.anchor === (inputAnchor ?? latest)
      ? lastTurn.attempt
      : undefined;

  useEffect(() => () => request.current?.controller.abort(), []);
  useEffect(() => {
    if (!pending && restoreInputFocus.current) {
      restoreInputFocus.current = false;
      questionInput.current?.focus({ preventScroll: true });
    }
  }, [pending]);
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
    if (!followUp && expiredDraft) {
      prepareRecovery(expiredDraft.focus?.turnIndex ?? expiredDraft.anchor, expiredDraft.focus ? undefined : question);
      return;
    }
    const standalone = followUp ? "standalone" in followUp : standaloneDraft;
    const scoped = followUp && "context" in followUp ? followUp : undefined;
    const anchored = followUp && "turnIndex" in followUp ? followUp : undefined;
    const selectedFocus = !standalone && !followUp ? inputFocus : undefined;
    const selectedAnchor = !standalone && !followUp ? inputAnchor : undefined;
    const anchor = anchored?.turnIndex ?? selectedAnchor ?? latest;
    const parent = answered(turns[anchor]);
    const history = standalone ? [] : recentQuestions(turns, anchor);
    const context = standalone ? undefined : (scoped?.context ?? parent?.context);
    const dialogue = standalone ? undefined : scoped ? scoped.dialogue : parent?.dialogue;
    let selectedRoom = anchored ? parent?.room : followUp ? currentRoom : inputRoom;
    if (followUp && "clearRoom" in followUp && followUp.clearRoom) {
      setDismissedRoom(room);
      selectedRoom = undefined;
    }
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
      selectedBranch:
        (selectedAnchor != null && (continuation != null || selectedAnchor !== latest)) ||
        (anchored != null && anchored.turnIndex !== latest),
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
      setContinuation(!startsTopic && attempt.selectedBranch ? turns.length : undefined);
      if (attempt.fromDraft && draft.trim() === question) {
        setDraft((current) => (current.trim() === question ? "" : current));
        setRecovery(undefined);
        setNewTopic(false);
      }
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
    if (remember) {
      restoreInputFocus.current = true;
      setTurns((previous) => [...previous, { status: "stopped", attempt: active.attempt }]);
    }
    setPending(undefined);
    setProgressLabel("");
  }

  function prepareRecovery(anchor: number, question?: string) {
    const previous = answered(turns[anchor]);
    if (!previous) return;
    const questions = recoveryQuestions(turns, anchor);
    if (question !== undefined) questions.push(question);
    const rebuilt = questions.map((text) => (/[。！？?！.!；;]$/u.test(text) ? text : `${text}。`)).join("\n");
    const complete = rebuilt.length <= QUESTION_LIMIT;
    const notice =
      question === undefined
        ? "请核对来源问题和筛选条件，重新查询后可继续查看明细或选择记录。"
        : "已带入本话题的提问和筛选条件。请核对草稿后重新查询。";
    setFocus(undefined);
    setContinuation(undefined);
    setViewedPage(undefined);
    setNewTopic(true);
    setDraft(complete ? rebuilt : (question ?? questions[0] ?? ""));
    setRecovery({
      room: previous.room,
      notice: complete ? notice : "本话题的文字超过单次提问上限。请在草稿中补上需要保留的筛选条件后查询。",
    });
    questionInput.current?.focus({ preventScroll: true });
  }

  function continueFrom(index: number, selected?: ResultFocus) {
    setContinuation(index);
    setFocus(selected);
    setRecovery(undefined);
    setNewTopic(false);
    questionInput.current?.focus({ preventScroll: true });
  }

  function resetContinuation() {
    if (shownFocus) setDismissedReference(shownFocus.record.token);
    setFocus(undefined);
    setContinuation(undefined);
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
                    setRecovery(undefined);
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
                  setContinuation(undefined);
                  setViewedPage(undefined);
                  setDismissedReference(undefined);
                  setRecovery(undefined);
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
              {shownRoom || shownFocus || shownContinuation ? (
                <Flex gap={token.marginXS} wrap aria-label="本次查询范围">
                  {shownRoom ? (
                    <Tag
                      closable={pending || source ? false : { "aria-label": "移除当前饲养间" }}
                      onClose={() => {
                        if (recovery) setRecovery({ ...recovery, room: undefined });
                        else setDismissedRoom(shownRoom);
                      }}
                    >
                      {shownRoom.id === currentRoom?.id ? "当前饲养间" : "查询饲养间"} · {shownRoom.name}
                    </Tag>
                  ) : null}
                  {shownFocus ? (
                    <Tag closable={pending ? false : { "aria-label": "移除结果引用" }} onClose={resetContinuation}>
                      {shownFocus.label}
                    </Tag>
                  ) : null}
                  {!shownFocus && shownContinuation ? (
                    <Tag
                      className="assistant-continuation"
                      closable={pending ? false : { "aria-label": "移除追问范围" }}
                      onClose={resetContinuation}
                    >
                      <span title={shownContinuation.question}>继续追问 · {shownContinuation.question}</span>
                    </Tag>
                  ) : null}
                </Flex>
              ) : null}
              {recovery ? (
                <Typography.Text type="secondary" role="status">
                  {recovery.notice}
                </Typography.Text>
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
                    {expiredDraft ? "恢复查询" : "查询"}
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
                        onClick={() => {
                          if (canRenew)
                            prepareRecovery(
                              attempt.focus?.turnIndex ?? attempt.anchor,
                              attempt.focus ? undefined : attempt.question,
                            );
                          else void runAttempt(attempt);
                        }}
                      >
                        {canRenew ? (attempt.focus ? "恢复来源查询" : "恢复这轮问题") : "重试这轮查询"}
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
                            if (row) continueFrom(index, selected);
                            else {
                              setViewedPage(selected);
                              if (focus?.turnIndex === index) resetContinuation();
                            }
                          }
                    }
                    onRecover={pending ? undefined : () => prepareRecovery(index)}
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
                  <Flex align="center" gap={token.marginXS} wrap>
                    {index !== latest ? (
                      <Button
                        type="text"
                        size="small"
                        disabled={Boolean(pending)}
                        style={{ minHeight: mobile ? 44 : undefined }}
                        aria-label={`继续追问：${question}`}
                        onClick={() => continueFrom(index)}
                      >
                        继续追问
                      </Button>
                    ) : null}
                    <AssistantFeedback turn={turn} previousQuestion={previousQuestion} />
                  </Flex>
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
