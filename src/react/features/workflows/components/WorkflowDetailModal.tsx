import {
  documentReturnLabels,
  statementReturnState,
  reimbursementReturnState,
} from "../../../../domain/workflowStatus";
import { formatPersonNames } from "../../../../domain/personNames";
import { DownloadOutlined } from "@ant-design/icons";
import { useMutation } from "@tanstack/react-query";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Descriptions, Flex, Tag, Timeline, Typography } from "antd";
import { Modal } from "../../../components/ui/Modal";
import { useState } from "react";

import { tagColors } from "../../../../theme/visual-system.mjs";
import type { QuantitySheetPaperAttachment } from "../../../../contracts/quantity";
import { ReimbursementReturnTag } from "../../../components/BillingTags";
import { downloadQuantitySheetPaperAttachment } from "../../../api/quantitySheets";
import type { BillingWorkflow, BillingWorkflowEvent } from "../../../api/workflows";
import { downloadWorkflowAttachmentArchive, useWorkflowDetail } from "../../../api/workflows";
import { formatDateTime, formatMoney, PageSkeleton } from "../../../components/WorkspaceUi";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { PaperAttachmentDownloadButton } from "../../billing/components/PaperAttachmentDownloadButton";
import { WorkflowScanManager } from "./WorkflowScanManager";
import { QueryFeedback } from "./LedgerListShared";

function timeLabel(value?: string) {
  return value ? formatDateTime(value) : "-";
}

function detailLine(label: string, value: string) {
  return (
    <div>
      <Typography.Text type="secondary">{label}：</Typography.Text>
      {value || "-"}
    </div>
  );
}

function registrationReturnedCards(workflow: BillingWorkflow) {
  const forms = workflow.reimbursementForms || [];
  if (!forms.length) {
    return detailLine("报销单号", (workflow.reimbursementFormNos || []).join("、"));
  }
  return (
    <>
      <div className="workflow-reimbursement-cards">
        {forms.map((entry, index) => (
          <div className="workflow-reimbursement-card" key={`${entry.formNo}-${index}`}>
            <Typography.Text strong className="workflow-reimbursement-card-title">
              报销单 {index + 1}
            </Typography.Text>
            {detailLine("报销单号", entry.formNo)}
            {entry.fundingBookNo ? detailLine("经费本编号", entry.fundingBookNo) : null}
            {detailLine("金额（元）", formatMoney(Number(entry.amount || 0)))}
          </div>
        ))}
      </div>
      <div className="workflow-reimbursement-total">
        {detailLine("总金额", formatMoney(Number(workflow.receivedAmount || 0)))}
      </div>
    </>
  );
}

function personName(value: string) {
  return <div>{value || "-"}</div>;
}

function eventTime(item: { at: string }) {
  return <Typography.Text type="secondary">{timeLabel(item.at)}</Typography.Text>;
}

function showEventNote(event: BillingWorkflowEvent) {
  const automaticRevertNotes = ["撤回，退回已发起", "撤回，退回已生成", "批量撤回，退回已发起", "批量撤回，退回已生成"];
  const automaticSentNote = /^按 PI 合表发起 .+ \d{4}-\d{2} 结算流程$/;
  return !(
    (event.eventType === "statement_sent" && automaticSentNote.test(event.note)) ||
    (event.eventType === "statement_locked" && ["锁定结算流程", "批量锁定结算流程"].includes(event.note)) ||
    (event.eventType === "statement_unlocked" && event.note === "解锁结算流程") ||
    ((event.eventType === "statement_archived_reverted" || event.eventType === "statement_sent_reverted") &&
      automaticRevertNotes.includes(event.note))
  );
}

export function WorkflowDetailModal({
  target,
  workflowId,
  recordable = false,
  onCancel,
  onRecord,
}: {
  target?: BillingWorkflow | null;
  workflowId?: string;
  recordable?: boolean;
  onCancel: () => void;
  onRecord?: (workflow: BillingWorkflow) => void;
}) {
  const id = target?.id ?? workflowId ?? "";
  const detail = useWorkflowDetail(id);
  const workflow = target ?? detail.data?.workflow;
  return (
    <Modal
      footer={
        recordable && target && onRecord ? (
          <Button type="primary" onClick={() => onRecord(target)}>
            补录报销单
          </Button>
        ) : null
      }
      rootClassName="app-modal-root workflow-detail-modal"
      open={Boolean(id)}
      title={workflow ? `结算流程详情 · ${workflow.month} ${formatPersonNames(workflow.pi)}` : "结算流程详情"}
      width={840}
      onCancel={onCancel}
    >
      {id ? (
        <>
          {detail.isPending ? <PageSkeleton embedded label="流程详情" variant="detail" rows={4} /> : null}
          <QueryFeedback
            loading={false}
            loadingText="正在加载流程详情..."
            error={detail.isError}
            errorText={`流程详情加载失败：${detail.error?.message || "请重试"}`}
            retry={() => void detail.refetch()}
          />
          {detail.data && !detail.isError ? <WorkflowDetailContent key={id} target={detail.data} /> : null}
        </>
      ) : null}
    </Modal>
  );
}

function WorkflowDetailContent({
  target,
}: {
  target: {
    workflow: BillingWorkflow;
    events: BillingWorkflowEvent[];
    quantitySheetAttachments?: QuantitySheetPaperAttachment[];
  };
}) {
  const workflow = target.workflow;
  const statementState = statementReturnState(workflow);
  const reimbursementState = reimbursementReturnState(workflow);
  const workflowAttachments = workflow.attachments || [];
  const paperAttachments = target.quantitySheetAttachments || [];
  const [expandedHistory, setExpandedHistory] = useState<Set<string>>(() => new Set());
  const feedback = useOperationFeedback();
  const downloadArchive = useMutation({
    mutationFn: downloadWorkflowAttachmentArchive,
    onSuccess: (fileName) => feedback.success("结算附件已开始下载", fileName),
    onError: (error) => feedback.error("结算附件下载失败", error.message),
  });

  const revised = Number(workflow?.currentVersionNo || 1) > 1;
  const reimbursementRequired = reimbursementState !== "not_required";
  const eventMeta: Record<string, { label: string }> = {
    statement_sent: { label: "发起结算流程" },
    statement_registered_archived: { label: "结算单/报销单交回" },
    statement_archived_reverted: { label: "撤回" },
    statement_sent_reverted: { label: "撤回" },
    statement_reimbursement_recorded: { label: "补录报销单" },
    statement_locked: { label: "锁定" },
    statement_unlocked: { label: "解锁" },
  };
  const eventLabel = (eventType: string) =>
    eventType === "statement_registered_archived" && !reimbursementRequired ? "结算单交回" : eventMeta[eventType].label;
  const allEvents = (target?.events || [])
    .filter((event) => eventMeta[event.eventType])
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const lastSent = [...allEvents].reverse().find((event) => event.eventType === "statement_sent");
  const lastRegistered = [...allEvents].reverse().find((event) => event.eventType === "statement_registered_archived");
  const lastLocked =
    workflow?.workflowStatus === "statement_locked"
      ? [...allEvents].reverse().find((event) => event.eventType === "statement_locked")
      : undefined;
  const effectiveIds = new Set([lastSent?.id, lastRegistered?.id, lastLocked?.id].filter(Boolean));
  const historyEvents = allEvents.filter((event) => !effectiveIds.has(event.id));

  const effectiveItems = [
    {
      at: workflow?.sheetUpdatedAt || "",
      color: "var(--primary)",
      title: <Typography.Text type="secondary">{timeLabel(workflow?.sheetUpdatedAt)}</Typography.Text>,
      content: (
        <>
          <Typography.Text strong>
            {workflow?.sourceType === "pi_merged_technical_service" ? "录入技术服务明细" : "录入数量统计表"}
          </Typography.Text>
          {personName(workflow?.manager || "")}
          {revised ? (
            <>
              {detailLine("更新时间", workflow?.sheetUpdatedAt ? formatDateTime(workflow.sheetUpdatedAt) : "")}
              {personName(workflow?.manager || "")}
            </>
          ) : null}
        </>
      ),
    },
    {
      at: workflow?.generatedAt || "",
      color: "var(--primary)",
      title: <Typography.Text type="secondary">{timeLabel(workflow?.generatedAt)}</Typography.Text>,
      content: (
        <>
          <Typography.Text strong>
            {workflow?.sourceType === "pi_merged_technical_service" ? "生成技术服务结算单" : "生成饲养费汇总表"}
          </Typography.Text>
          <div>
            <Typography.Text type="secondary">系统</Typography.Text>
          </div>
          {revised ? (
            <>
              {detailLine("更新时间", workflow?.generatedAt ? formatDateTime(workflow.generatedAt) : "")}
              {detailLine("更新原因", "数量统计表更新后重新生成")}
            </>
          ) : null}
        </>
      ),
    },
    ...allEvents
      .filter((event) => effectiveIds.has(event.id))
      .map((event) => {
        return {
          at: event.at,
          color: "var(--primary)",
          title: eventTime(event),
          content: (
            <>
              <Typography.Text strong>{eventLabel(event.eventType)}</Typography.Text>
              {personName(event.actor?.displayName || "")}
              {event.note && showEventNote(event)
                ? detailLine(
                    event.eventType === "statement_archived_reverted" || event.eventType === "statement_sent_reverted"
                      ? "撤回原因"
                      : "说明",
                    event.note,
                  )
                : null}
              {event.eventType === "statement_registered_archived" ? (
                <>
                  <div className="workflow-registration-card">
                    <div className="workflow-registration-status">
                      <Tag
                        color={statementState === "returned" ? tagColors.document.statement : tagColors.status.default}
                      >
                        结算单 {documentReturnLabels[statementState]}
                      </Tag>
                    </div>
                    {workflow?.signedStatementNote ? detailLine("备注", workflow.signedStatementNote) : null}
                  </div>
                  {reimbursementRequired ? (
                    <div className="workflow-registration-card">
                      <div className="workflow-registration-status">
                        <ReimbursementReturnTag workflow={workflow} />
                      </div>
                      {reimbursementState === "returned" ? (
                        <>
                          {registrationReturnedCards(workflow)}
                          {workflow?.reimbursementFormNote ? detailLine("备注", workflow.reimbursementFormNote) : null}
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : null}
            </>
          ),
        };
      }),
  ];

  const historyTimelineItems = (events: BillingWorkflowEvent[]) => {
    const historyKey = events.map((event) => event.id).join(",");
    const expanded = expandedHistory.has(historyKey);
    const trigger = {
      color: "gray",
      content: (
        <Button
          aria-expanded={expanded}
          className="workflow-history-trigger"
          size="small"
          type="text"
          onClick={() =>
            setExpandedHistory((current) => {
              const next = new Set(current);
              if (expanded) next.delete(historyKey);
              else next.add(historyKey);
              return next;
            })
          }
        >
          {expanded ? "收起历史修改" : `历史修改（${events.length} 条）`}
        </Button>
      ),
    };
    if (expanded) {
      return [
        trigger,
        ...events.map((event) => {
          return {
            color: "gray",
            title: eventTime(event),
            content: (
              <div className="workflow-history-event">
                <Typography.Text strong>{eventLabel(event.eventType)}</Typography.Text>
                {personName(event.actor?.displayName || "")}
                {event.note && showEventNote(event)
                  ? detailLine(
                      event.eventType === "statement_archived_reverted" || event.eventType === "statement_sent_reverted"
                        ? "撤回原因"
                        : "说明",
                      event.note,
                    )
                  : null}
                {event.signedStatementNote ? detailLine("结算单备注", event.signedStatementNote) : null}
                {event.reimbursementFormNote ? detailLine("报销单备注", event.reimbursementFormNote) : null}
              </div>
            ),
          };
        }),
      ];
    }
    return [trigger];
  };
  const items = effectiveItems.flatMap((item, index) => {
    const previousAt = index ? effectiveItems[index - 1].at : "";
    const historyBeforeItem = historyEvents.filter(
      (event) => (!previousAt || event.at > previousAt) && (!item.at || event.at <= item.at),
    );
    return [...(historyBeforeItem.length ? historyTimelineItems(historyBeforeItem) : []), item];
  });
  const lastEffectiveAt = effectiveItems.at(-1)?.at || "";
  const trailingHistory = historyEvents.filter((event) => !lastEffectiveAt || event.at > lastEffectiveAt);
  if (trailingHistory.length) items.push(...historyTimelineItems(trailingHistory));

  return (
    <div className="workflow-detail-content">
      <Descriptions
        className="workflow-detail-overview"
        size="small"
        column={2}
        items={[
          { key: "pi", label: "负责人", children: formatPersonNames(workflow.pi) },
          { key: "month", label: "结算月份", children: workflow.month },
          {
            key: "amount",
            label: "结算金额",
            children: workflow.totalAmount == null ? "—" : formatMoney(Number(workflow.totalAmount)),
          },
          { key: "returned", label: "结算单", children: documentReturnLabels[statementState] },
        ]}
      />
      <section className="workflow-detail-section" aria-label="流转记录">
        <Typography.Title level={4}>流转记录</Typography.Title>
        <Timeline className="workflow-timeline" items={items} mode="start" />
      </section>
      <section className="workflow-detail-section" aria-label="附件">
        <Flex align="center" justify="space-between" gap={8} style={{ marginBottom: 12 }}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            附件
          </Typography.Title>
          <WorkflowScanManager workflow={workflow} />
        </Flex>
        {workflowAttachments.length ? (
          <Flex vertical align="start" gap={8}>
            {workflowAttachments.map((attachment) => (
              <Button
                key={attachment.id}
                className="workflow-attachment-link"
                icon={<DownloadOutlined aria-hidden />}
                href={`/api/billing-workflows/attachments/${attachment.id}`}
                target="_blank"
                rel="noreferrer"
                type="link"
              >
                {attachment.kind === "settlement"
                  ? workflow?.sourceType === "pi_merged_technical_service"
                    ? "技术服务费结算单"
                    : "饲养费结算单"
                  : "报销单"}{" "}
                · {attachment.originalName}
              </Button>
            ))}
          </Flex>
        ) : null}
        {paperAttachments.length ? (
          <Flex vertical align="start" gap={4}>
            <Typography.Text strong>纸质数量统计表</Typography.Text>
            {paperAttachments.map((attachment) => (
              <PaperAttachmentDownloadButton
                key={attachment.sheetId}
                className="workflow-attachment-link"
                download={() => downloadQuantitySheetPaperAttachment(attachment.sheetId)}
                type="link"
              >
                {attachment.fileName}
              </PaperAttachmentDownloadButton>
            ))}
          </Flex>
        ) : null}
        {workflowAttachments.length || paperAttachments.length ? (
          <Button
            className="workflow-attachment-archive"
            icon={<DownloadOutlined aria-hidden />}
            loading={downloadArchive.isPending}
            onClick={() => downloadArchive.mutate(workflow.id)}
          >
            打包下载
          </Button>
        ) : (
          <Typography.Text type="secondary">无附件</Typography.Text>
        )}
      </section>
    </div>
  );
}
