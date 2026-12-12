import { MessageOutlined } from "@ant-design/icons";
import Bubble, { type BubbleItemType, type BubbleListProps } from "@ant-design/x/es/bubble";
import Prompts from "@ant-design/x/es/prompts";
import Welcome from "@ant-design/x/es/welcome";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Flex, Spin, Tag, Typography, theme, type GetRef } from "antd";
import { useEffect, useRef } from "react";

import type { AssistantQueryResult, AssistantRoom, AssistantTarget } from "../../../contracts/assistant";
import { MarkdownContent } from "../../components/MarkdownContent";
import { AssistantChoices } from "./AssistantChoices";
import { AssistantFeedback } from "./AssistantFeedback";
import { AssistantResults } from "./AssistantResults";
import type { QueryAttempt, Submission, Turn } from "./assistantConversationState";

export { AssistantComposer } from "./AssistantComposer";

const bubbleRoles: BubbleListProps["role"] = {
  user: {
    placement: "end",
    variant: "filled",
    shape: "corner",
    classNames: { content: "assistant-question-surface" },
  },
  ai: {
    placement: "start",
    variant: "borderless",
    styles: { root: { paddingInline: 0 } },
    classNames: { body: "assistant-answer-body" },
  },
};

function questionBubble(index: number, question: string, room?: AssistantRoom): BubbleItemType {
  return {
    key: `question-${index}`,
    role: "user",
    content: (
      <div className="assistant-question">
        {room ? <Tag>{room.name}</Tag> : null}
        {question}
      </div>
    ),
  };
}

export function AssistantConversation({
  open,
  turns,
  latest,
  pending,
  progressLabel,
  mobile,
  examples,
  onExample,
  canLocate,
  locate,
  onContinue,
  onRecover,
  onReference,
  onRetry,
  onSubmit,
}: {
  open: boolean;
  turns: Turn[];
  latest: number;
  pending?: QueryAttempt;
  progressLabel: string;
  mobile: boolean;
  examples: readonly string[];
  onExample: (example: string) => void;
  canLocate: (target: AssistantTarget) => boolean;
  locate: (target: AssistantTarget) => Promise<void>;
  onContinue: (index: number) => void;
  onRecover: (index: number, question?: string) => void;
  onReference: (index: number, result: AssistantQueryResult, row?: number) => void;
  onRetry: (attempt: QueryAttempt) => Promise<void>;
  onSubmit: (question: string, followUp?: Submission) => void;
}) {
  const { token } = theme.useToken();
  const list = useRef<GetRef<typeof Bubble.List>>(null);
  const hasProgress = Boolean(progressLabel);
  useEffect(() => {
    const index = pending ? turns.length : turns.length - 1;
    if (!open || index < 0 || !list.current?.scrollBoxNativeElement) return;
    // Show the start of a completed reply and follow the first progress line of a request.
    list.current.scrollTo({
      key: `answer-${index}`,
      block: !pending && turns[index].status === "answered" ? "start" : "end",
      behavior: "instant",
    });
  }, [open, turns, pending, hasProgress]);

  if (!turns.length && !pending) {
    return (
      <Flex vertical gap={token.marginSM} className="assistant-empty">
        <Welcome
          title="可以这样问"
          description={mobile ? undefined : "选择示例可填入下方输入框，修改后再查询。"}
          variant="borderless"
          styles={{ root: { padding: 0 }, description: { color: token.colorTextSecondary } }}
        />
        <Prompts
          vertical
          aria-label="示例问题"
          classNames={{ item: "assistant-prompt" }}
          styles={mobile ? undefined : { list: { alignItems: "stretch", gap: token.marginXS } }}
          items={examples.map((example) => ({ key: example, label: example, icon: <MessageOutlined aria-hidden /> }))}
          onItemClick={({ data }) => onExample(data.key)}
        />
      </Flex>
    );
  }

  const items = turns.flatMap<BubbleItemType>((turn, index) => {
    if (turn.status !== "answered") {
      const { attempt, error } = turn;
      const status = error?.status;
      const canRetry = status === undefined || status === 200 || status === 429 || status >= 500;
      const canRenew = status === 410 && turns[attempt.focus?.turnIndex ?? attempt.anchor]?.status === "answered";
      return [
        questionBubble(index, attempt.question, attempt.room),
        {
          key: `answer-${index}`,
          role: "ai",
          status: error ? "error" : "abort",
          content: (
            <Flex vertical gap={token.marginXS}>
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
          ),
        },
      ];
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
    return [
      questionBubble(index, question, askedRoom),
      {
        key: `answer-${index}`,
        role: "ai",
        status: "success",
        content: (
          <Flex vertical gap={token.marginSM}>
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
        ),
      },
    ];
  });
  if (pending) {
    items.push(questionBubble(turns.length, pending.question, pending.room), {
      key: `answer-${turns.length}`,
      role: "ai",
      status: "loading",
      content: (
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
      ),
    });
  }

  return (
    <div className="assistant-conversation" role="log" aria-label="查询对话">
      <Bubble.List
        ref={list}
        autoScroll={false}
        role={bubbleRoles}
        items={items}
        classNames={{ root: "assistant-bubbles", scroll: "assistant-bubble-scroll" }}
      />
    </div>
  );
}
