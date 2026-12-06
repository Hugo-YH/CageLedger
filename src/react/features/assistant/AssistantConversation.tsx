import { Alert, Button, Flex, Spin, Tag, Typography, theme } from "antd";
import type { Ref } from "react";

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
import { MarkdownContent } from "../../components/MarkdownContent";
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
export type Turn = AnsweredTurn | { status: "failed" | "stopped"; attempt: QueryAttempt; error?: QueryFailure };
export type Submission =
  | { context: AssistantContext; action: AssistantAction; dialogue?: AssistantDialogue; turnIndex: number }
  | { turnIndex: number; clearRoom?: boolean; clarificationChoice?: string }
  | { standalone: true; clearRoom?: boolean };
export type ResultFocus = { record: AssistantRecord; turnIndex: number; label: string };
export type QueryAttempt = {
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
export type QueryFailure = { message: string; status?: number; requestId?: string };

export function AssistantConversation({
  turns,
  latest,
  pending,
  progressLabel,
  mobile,
  answerRef,
  activityRef,
  canLocate,
  locate,
  onContinue,
  onRecover,
  onReference,
  onRetry,
  onSubmit,
}: {
  turns: Turn[];
  latest: number;
  pending?: QueryAttempt;
  progressLabel: string;
  mobile: boolean;
  answerRef: Ref<HTMLDivElement>;
  activityRef: Ref<HTMLDivElement>;
  canLocate: (target: AssistantTarget) => boolean;
  locate: (target: AssistantTarget) => Promise<void>;
  onContinue: (index: number) => void;
  onRecover: (index: number, question?: string) => void;
  onReference: (index: number, result: AssistantQueryResult, row?: number) => void;
  onRetry: (attempt: QueryAttempt) => Promise<void>;
  onSubmit: (question: string, followUp?: Submission) => void;
}) {
  const { token } = theme.useToken();
  return (
    <Flex vertical gap={token.marginMD} role="log" aria-label="查询对话">
      {turns.map((turn, index) => {
        if (turn.status !== "answered") {
          const { attempt, error } = turn;
          const status = error?.status;
          const canRetry = status === undefined || status === 200 || status === 429 || status >= 500;
          const canRenew = status === 410 && turns[attempt.focus?.turnIndex ?? attempt.anchor]?.status === "answered";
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
                        onRecover(
                          attempt.focus?.turnIndex ?? attempt.anchor,
                          attempt.focus ? undefined : attempt.question,
                        );
                      else void onRetry(attempt);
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
            <Flex ref={index === turns.length - 1 ? answerRef : undefined} vertical gap={token.marginSM}>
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
                locate={locate}
                onReference={pending ? undefined : (result, row) => onReference(index, result, row)}
                onRecover={pending ? undefined : () => onRecover(index)}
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
                    onSubmit(choice.label, { turnIndex: index, clarificationChoice: choice.clarificationChoice });
                  } else if ("question" in choice) {
                    void onSubmit(
                      choice.question,
                      choice.continuesPrevious
                        ? { turnIndex: index, clearRoom: choice.clearRoom }
                        : { standalone: true, clearRoom: choice.clearRoom },
                    );
                  } else if (context)
                    void onSubmit(choice.label, { context, action: choice.action, dialogue, turnIndex: index });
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
                    onClick={() => onContinue(index)}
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
              aria-hidden={!progressLabel}
              type="secondary"
              style={{ minBlockSize: token.fontSize * token.lineHeight, overflowWrap: "anywhere" }}
            >
              {progressLabel}
            </Typography.Text>
          </Flex>
        </Flex>
      ) : null}
      <div ref={activityRef} />
    </Flex>
  );
}
