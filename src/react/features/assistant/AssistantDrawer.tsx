import { DeleteOutlined, PlusOutlined, RobotOutlined } from "@ant-design/icons";
import type { Sender } from "@ant-design/x";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Flex, FloatButton, Tag, Typography, theme, type GetRef } from "antd";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import type {
  AssistantMessage,
  AssistantQueryResult,
  AssistantRoom,
  AssistantTarget,
} from "../../../contracts/assistant";
import { MOBILE_LIST_PAGE_SIZE } from "../../api/pagination";
import { askAssistant } from "../../api/assistant";
import { ApiError } from "../../api/client";
import { PageSkeleton } from "../../components/PageSkeleton";
import { Drawer } from "../../components/ui/Drawer";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import {
  QUESTION_LIMIT,
  type QueryAttempt,
  type QueryFailure,
  type ResultFocus,
  type Submission,
  type Turn,
} from "./assistantConversationState";

const AssistantComposer = lazy(() =>
  import("./AssistantConversation").then((module) => ({ default: module.AssistantComposer })),
);
const AssistantConversation = lazy(() =>
  import("./AssistantConversation").then((module) => ({ default: module.AssistantConversation })),
);

type RecoveryDraft = { room?: AssistantRoom; notice: string };

function resultFocus(result: AssistantQueryResult, turnIndex: number, row?: number): ResultFocus | undefined {
  if (!result.reference || !result.rows.length) return undefined;
  const first = (result.page?.offset ?? 0) + 1;
  const range = row ? `第 ${first + row - 1} 条` : `第 ${first}–${first + result.rows.length - 1} 条`;
  return { record: { token: result.reference, row }, turnIndex, label: `${result.label} · ${range}` };
}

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
  const shortViewport = useMediaQuery("(max-height: 479px)");
  // Keep the content mounted after the first open so a closed drawer retains its transcript.
  const [open, setOpen] = useState<boolean>();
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
  const questionInput = useRef<GetRef<typeof Sender>>(null);
  const restoreInputFocus = useRef(false);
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

  function submit(question: string, followUp?: Submission) {
    if (request.current || !question || question.length > QUESTION_LIMIT) return;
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
      mobile || selectedRoom || record || arrivalContext || clarificationChoice
        ? {
            roomId: selectedRoom?.id,
            record,
            arrivalContext,
            clarificationChoice,
            pageSize: mobile ? MOBILE_LIST_PAGE_SIZE : undefined,
          }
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

  function referenceResult(index: number, result: AssistantQueryResult, row?: number) {
    const selected = resultFocus(result, index, row);
    if (row) continueFrom(index, selected);
    else {
      setViewedPage(selected);
      if (focus?.turnIndex === index) resetContinuation();
    }
  }

  async function findRecord(target: AssistantTarget) {
    if (await locate(target)) setOpen(false);
  }

  return (
    <>
      <FloatButton
        aria-label="打开 CageLedger 助手"
        aria-haspopup="dialog"
        className="ant-workspace-assistant-trigger"
        icon={<RobotOutlined aria-hidden />}
        tooltip={mobile ? undefined : { title: open ? null : "CageLedger 助手", placement: "left" }}
        style={{ zIndex: "var(--z-float)" }}
        styles={{ icon: { color: token.colorPrimaryText } }}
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
        open={Boolean(open)}
        afterOpenChange={(visible) => {
          // Keep focus if the user already navigated to a prompt or another control during the slide.
          if (
            visible &&
            !mobile &&
            !pending &&
            document.activeElement !== document.body &&
            questionInput.current?.nativeElement &&
            document.activeElement?.contains(questionInput.current.nativeElement)
          ) {
            questionInput.current?.focus({ preventScroll: true });
          }
        }}
        onClose={() => setOpen(false)}
        size={mobile ? "100%" : "min(620px, 100vw)"}
        styles={{
          body: {
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            paddingBlock: shortViewport ? token.paddingXS : token.padding,
            paddingInline: token.paddingXS,
          },
        }}
        extra={
          turns.length || draft || pending ? (
            <Flex gap={token.marginXXS} wrap>
              {turns.length > 0 ? (
                <Button
                  type="text"
                  className="assistant-topic"
                  icon={mobile ? undefined : <PlusOutlined aria-hidden />}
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
                icon={<DeleteOutlined aria-hidden />}
                style={mobile ? { minWidth: 44, minHeight: 44 } : undefined}
                onClick={() => {
                  if (request.current) restoreInputFocus.current = true;
                  else questionInput.current?.focus({ preventScroll: true });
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
          open === undefined ? null : (
            <Flex
              vertical
              gap={token.marginXS}
              style={{ width: "100%", paddingBlockEnd: "env(safe-area-inset-bottom)" }}
            >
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
              <Suspense fallback={null}>
                <AssistantComposer
                  inputRef={questionInput}
                  value={draft}
                  pending={Boolean(pending)}
                  compact={mobile || shortViewport}
                  newTopic={newTopic}
                  recover={Boolean(expiredDraft)}
                  onChange={setDraft}
                  onSubmit={submit}
                  onCancel={stop}
                />
              </Suspense>
            </Flex>
          )
        }
      >
        {open === undefined ? null : (
          <Suspense fallback={<PageSkeleton embedded label="CageLedger 助手" variant="detail" />}>
            <AssistantConversation
              open={Boolean(open)}
              turns={turns}
              latest={latest}
              pending={pending}
              progressLabel={progressLabel}
              mobile={mobile}
              examples={
                currentRoom ? ["这里还有几个空笼位？", "这里这周会到多少动物？", "这里有哪些待进驻任务？"] : examples
              }
              onExample={(question) => {
                setDraft(question);
                questionInput.current?.focus({ preventScroll: true });
              }}
              canLocate={canLocate}
              locate={findRecord}
              onContinue={continueFrom}
              onRecover={prepareRecovery}
              onReference={referenceResult}
              onRetry={runAttempt}
              onSubmit={submit}
            />
          </Suspense>
        )}
      </Drawer>
    </>
  );
}
