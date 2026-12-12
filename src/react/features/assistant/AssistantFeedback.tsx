import { MessageOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { type GetRef } from "antd";
import { useRef, useState } from "react";

import type { AssistantAnswer, AssistantRoom, AssistantSummary } from "../../../contracts/assistant";
import { MAX_ASSISTANT_FEEDBACK_CONTEXT } from "../../../contracts/feedback";
import { speciesLabel } from "../../../domain/intake";
import { useSystemInfo } from "../../api/administration";
import { ModalPresence } from "../../components/ui/ModalPresence";
import { FeedbackCreateDrawer } from "../feedback/FeedbackCreateDrawer";
import { feeMetrics, number, yuan } from "./assistantResultFormatting";

type FeedbackTurn = Pick<AssistantAnswer, "requestId" | "answer" | "clarification" | "summary" | "evidence"> & {
  question: string;
  room?: AssistantRoom;
};

function summaryResult(summary: AssistantSummary) {
  if (!summary.groups.length) return "未查到符合条件的记录。";
  const remaining = summary.groups.length - 3;
  let lines: string[];
  if (summary.kind === "feeding_fee") {
    const metric = feeMetrics.find(({ key }) => key === summary.feeMetric) ?? feeMetrics[0];
    lines = summary.groups.slice(0, 3).map(({ pi, amounts }) => {
      const { completeTotal, knownSubtotal, knownMonths } = amounts[metric.key];
      const value = completeTotal ?? knownSubtotal;
      const qualifier = completeTotal == null && value != null ? `（已知小计，${knownMonths} 个月）` : "";
      return `${pi || "未填写项目负责人"} · ${metric.label} ${value == null ? "待核实" : yuan.format(value)}${qualifier}`;
    });
  } else {
    const ledger = summary.source === "quantity_sheets";
    lines = summary.groups.slice(0, 3).map((group) => {
      const cages = ledger ? group.recordedCages : group.activeCages;
      const animals = group.recordedAnimals;
      return [
        group.pi || "未填写项目负责人",
        animals == null ? "只数待核对" : `已登记 ${number.format(animals)} 只`,
        cages == null ? "" : `${ledger ? "笼数" : "在用笼位"} ${number.format(cages)}`,
      ]
        .filter(Boolean)
        .join(" · ");
    });
  }
  return [...lines, ...(remaining > 0 ? [`另有 ${remaining} 组`] : [])].join("\n");
}

function feedbackContext(
  { question, room, answer, clarification, summary, evidence }: FeedbackTurn,
  previous?: string,
) {
  const scope = [...(evidence?.scopeLabels ?? [])];
  if (room && !scope.some((label) => label.includes(room.name))) scope.push(`饲养间 ${room.name}`);
  if (summary) {
    const role = summary.personRole === "owner" ? "实验负责人" : "项目负责人";
    if (summary.person) scope.push(`${role} ${summary.person}`);
    if (summary.iacuc) scope.push(`IACUC ${summary.iacuc}`);
    if (summary.species) scope.push(speciesLabel(summary.species));
    if (summary.kind === "feeding_fee") {
      scope.push(summary.period.months.join("、"));
      if (summary.period.cutoff) scope.push(`核算截至 ${summary.period.cutoff}`);
    } else {
      scope.push(summary.source === "quantity_sheets" ? "数量统计表" : "笼位图", `截至 ${summary.period.asOf}`);
    }
  }
  const scopeText = [...new Set(scope.filter(Boolean))].join(" · ");
  const conclusion = clarification
    ? [clarification.title, clarification.description].filter(Boolean).join("\n")
    : summary
      ? summaryResult(summary)
      : answer;
  const text = [
    previous && `上一问\n${previous}`,
    `本轮提问\n${question}`,
    scopeText && `查询范围\n${scopeText}`,
    conclusion && `回答摘要\n${conclusion}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return text.length <= MAX_ASSISTANT_FEEDBACK_CONTEXT
    ? text
    : text.slice(0, MAX_ASSISTANT_FEEDBACK_CONTEXT - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…";
}

export function AssistantFeedback({ turn, previousQuestion }: { turn: FeedbackTurn; previousQuestion?: string }) {
  const [draft, setDraft] = useState<number | null>(null);
  const nextDraft = useRef(0);
  const trigger = useRef<GetRef<typeof Button>>(null);
  const close = () => setDraft(null);
  return (
    <>
      <Button
        ref={trigger}
        type="text"
        icon={<MessageOutlined aria-hidden />}
        className="assistant-feedback"
        onClick={() => setDraft(++nextDraft.current)}
      >
        反馈此回答
      </Button>
      <ModalPresence>
        {draft === null ? null : (
          <AssistantFeedbackDraft
            key={draft}
            close={close}
            requestId={turn.requestId}
            initialAssistantContext={feedbackContext(turn, previousQuestion)}
            onDismissed={() => trigger.current?.focus({ preventScroll: true })}
          />
        )}
      </ModalPresence>
    </>
  );
}

function AssistantFeedbackDraft({
  close,
  requestId,
  initialAssistantContext,
  onDismissed,
}: {
  close: () => void;
  requestId?: string;
  initialAssistantContext: string;
  onDismissed: () => void;
}) {
  const system = useSystemInfo();
  return (
    <FeedbackCreateDrawer
      build={system.data?.build || ""}
      open
      page="assistant"
      assistantRequestId={requestId}
      initialAssistantContext={initialAssistantContext}
      initialModule="CageLedger 助手"
      defaultIncludeDiagnostics={false}
      submissionNotice="反馈将在「帮助与反馈」留档，配置 Gitea 后会同步至项目工单。请填写可共享的问题描述。"
      onClose={close}
      onDismissed={onDismissed}
      onCreated={close}
    />
  );
}
