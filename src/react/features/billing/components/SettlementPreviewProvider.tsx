import { useCallback, useEffect, useMemo, useRef, useState, type PropsWithChildren } from "react";

import { settlementCandidateScope } from "../../../../domain/settlementCandidateScope";
import { buildSettlementNoticeEmail, type SettlementNoticeEmail } from "../../../../domain/settlementNotice";
import { ApiError } from "../../../api/client";
import type { BillingStatementResponse, SessionUser, SettlementCandidate } from "../../../api/contracts";
import {
  downloadSettlementPaperAttachments,
  usePreviewSettlementNotice,
  useSettlementActions,
} from "../../../api/settlements";
import { useAdvanceWorkflow } from "../../../api/workflows";
import { ModalPresence } from "../../../components/ui";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { useLatestRequest } from "../../../hooks/useLatestRequest";
import type { usePdfExport } from "../hooks/usePdfExport";
import { SettlementNoticeModal } from "./SettlementNoticeModal";
import { SettlementPreviewModal, type SettlementDownloadKind } from "./SettlementPreviewModal";
import { canWithdrawCandidate, SettlementPreviewContext } from "./settlementPreviewContext";

export function SettlementPreviewProvider({
  source,
  user,
  exportPdf,
  pdfExporting,
  children,
}: PropsWithChildren<{
  source: "quantity_sheet" | "cage_map";
  user: SessionUser;
  exportPdf: ReturnType<typeof usePdfExport>["exportPdf"];
  pdfExporting: boolean;
}>) {
  const [selected, setSelected] = useState<SettlementCandidate | null>(null);
  const [result, setResult] = useState<BillingStatementResponse | null>(null);
  const [noticeEmail, setNoticeEmail] = useState<{
    candidate: SettlementCandidate;
    email: SettlementNoticeEmail;
    sourceVersions: Record<string, string>;
    confirmed?: boolean;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const [noticeStale, setNoticeStale] = useState(false);
  const feedback = useOperationFeedback();
  const [previewError, setPreviewError] = useState("");
  const [activeId, setActiveId] = useState("");
  const { preview, initiate } = useSettlementActions();
  const noticePreview = usePreviewSettlementNotice();
  const [previewPending, setPreviewPending] = useState(false);
  const [paperDownloading, setPaperDownloading] = useState(false);
  const paperDownloadInFlight = useRef(false);
  const isPending = previewPending || initiate.isPending;
  const advance = useAdvanceWorkflow();
  const request = useLatestRequest();
  const generating = useRef<{ controller?: AbortController } | null>(null);
  const returnToPreview = useRef<SettlementCandidate | null>(null);
  const mounted = useRef(true);
  const returnFocus = useRef<HTMLElement | null>(null);
  const restoreFocusAfterClose = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generating.current?.controller?.abort();
    };
  }, []);

  const previewStatement = preview.mutateAsync;
  const initiateStatement = initiate.mutateAsync;

  const generateFor = useCallback(
    async (
      candidate: SettlementCandidate,
      persist: boolean,
      sourceVersions?: Record<string, string>,
    ): Promise<BillingStatementResponse | null> => {
      if (generating.current) return null;
      const operation = { controller: persist ? undefined : new AbortController() };
      generating.current = operation;
      setPreviewPending(!persist);
      setActiveId(candidate.id);
      const isCurrent = request.begin();
      if (!persist) {
        setSelected(candidate);
        setResult(null);
        setPreviewError("");
        setNotice("");
      }
      try {
        const target = settlementCandidateScope(candidate, source);
        const response = persist
          ? await initiateStatement({
              ...target,
              sourceVersions,
            })
          : await previewStatement({ ...target, signal: operation.controller?.signal });
        if (!isCurrent()) return null;
        setSelected(candidate);
        setResult(response);
        if (persist) feedback.success("结算流程已发起", `${candidate.pi} · ${candidate.month}，可到单据跟踪继续处理。`);
        setNotice("");
        return response;
      } catch (error) {
        if (isCurrent()) {
          const message = error instanceof Error ? error.message : "生成结算单失败";
          if (!persist) setPreviewError(message);
          if (persist) {
            setNotice(message);
            setNoticeStale(error instanceof ApiError && error.status === 409);
          }
        }
        return null;
      } finally {
        if (generating.current === operation) {
          generating.current = null;
          if (mounted.current) {
            setPreviewPending(false);
            setActiveId("");
          }
        }
      }
    },
    [initiateStatement, previewStatement, request, feedback, source],
  );

  function noticeFor(candidate: SettlementCandidate, statement: { pi: string; month: string; totalAmount: number }) {
    return buildSettlementNoticeEmail({
      ...statement,
      feeType: candidate.feeType,
      staffName: user.displayName,
      staffPhone: user.phone,
    });
  }

  async function prepareNoticeEmail(candidate: SettlementCandidate, replacing = false) {
    if (generating.current) return;
    returnToPreview.current = null;
    const operation = { controller: new AbortController() };
    generating.current = operation;
    setPreviewPending(true);
    setActiveId(candidate.id);
    const isCurrent = request.begin();
    try {
      const response = await noticePreview.mutateAsync({
        ...settlementCandidateScope(candidate, source),
        signal: operation.controller.signal,
      });
      if (!isCurrent()) return;
      setNoticeEmail({
        candidate,
        sourceVersions: { ...response.sourceVersions },
        email: noticeFor(candidate, response.statement),
      });
      setNotice("");
      setNoticeStale(false);
    } catch (error) {
      if (isCurrent()) {
        const message = error instanceof Error ? error.message : "生成结算通知失败";
        if (replacing) setNotice(message);
        else setPreviewError(message);
      }
    } finally {
      if (generating.current === operation) {
        generating.current = null;
        if (mounted.current) {
          setPreviewPending(false);
          setActiveId("");
        }
      }
    }
  }

  async function confirmNoticeEmail() {
    if (!noticeEmail || noticeEmail.confirmed || noticeStale) return null;
    const reviewed = noticeEmail;
    const confirmed = await generateFor(reviewed.candidate, true, reviewed.sourceVersions);
    const returning = returnToPreview.current;
    if (returning) {
      returnToPreview.current = null;
      if (mounted.current) await generateFor(returning, false);
      return null;
    }
    if (!confirmed) return null;
    const email = noticeFor(reviewed.candidate, confirmed.statement);
    setNoticeEmail({ ...reviewed, email, confirmed: true });
    setSelected((current) => (current ? { ...current, hasWorkflow: true, workflowStatus: "statement_sent" } : current));
    return email;
  }

  async function revertFor(candidate: SettlementCandidate, note: string) {
    if (!candidate.workflowId) return;
    await advance.mutateAsync({ workflowId: candidate.workflowId, toStatus: "statement_generated", note });
    setSelected(null);
    setResult(null);
    feedback.success("结算流程已撤回", `${candidate.pi} · ${candidate.month}，可重新发起结算。`);
  }

  async function downloadSelected(candidate: SettlementCandidate, kind: SettlementDownloadKind) {
    if (!result || pdfExporting || paperDownloadInFlight.current) return;
    const item = { ...settlementCandidateScope(candidate, source), documentVersion: result.documentVersion };
    if (kind !== "pdf" && (!item.documentVersion || !result.quantitySheetAttachments?.length)) return;
    if (kind === "paper") {
      paperDownloadInFlight.current = true;
      setPaperDownloading(true);
      try {
        const filename = await downloadSettlementPaperAttachments(item);
        feedback.success("纸质附件已开始下载", filename);
      } catch (error) {
        feedback.error("纸质附件下载失败", error instanceof Error ? error.message : "请稍后重试");
      } finally {
        paperDownloadInFlight.current = false;
        if (mounted.current) setPaperDownloading(false);
      }
      return;
    }
    try {
      await exportPdf(
        kind === "zip"
          ? { kind: "settlement_paper_attachments", items: [item], single: true }
          : { kind: "billing_statement", items: [item] },
      );
    } catch {
      // The shared PDF task owns the result.
    }
  }

  function close() {
    returnToPreview.current = null;
    restoreFocusAfterClose.current = true;
    request.invalidate();
    if (generating.current?.controller) {
      generating.current.controller.abort();
      generating.current = null;
      setPreviewPending(false);
      setActiveId("");
    }
    setSelected(null);
    setResult(null);
    setNoticeEmail(null);
    setPreviewError("");
  }

  function cancelNoticeEmail() {
    if (!noticeEmail) return;
    const candidate = noticeEmail.candidate;
    request.invalidate();
    setNoticeEmail(null);
    if (noticeEmail.confirmed) return;
    if (generating.current) {
      // A submitted write keeps its ownership; refresh only when it has settled.
      returnToPreview.current = candidate;
      setResult(null);
      return;
    }
    void generateFor(candidate, false);
  }

  function restoreFocus() {
    if (!restoreFocusAfterClose.current) return;
    restoreFocusAfterClose.current = false;
    const trigger = returnFocus.current;
    returnFocus.current = null;
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  const controller = useMemo(
    () => ({
      pending: isPending,
      previewingId: isPending ? activeId : "",
      open: (candidate: SettlementCandidate, trigger?: HTMLElement) => {
        if (trigger?.isConnected) returnFocus.current = trigger;
        void generateFor(candidate, false);
      },
    }),
    [activeId, generateFor, isPending],
  );

  return (
    <SettlementPreviewContext.Provider value={controller}>
      {children}
      <ModalPresence>
        {noticeEmail ? (
          <SettlementNoticeModal
            key={`notice:${noticeEmail.candidate.id}`}
            email={noticeEmail.email}
            error={notice}
            pending={isPending}
            confirmed={Boolean(noticeEmail.confirmed)}
            onCancel={cancelNoticeEmail}
            onConfirm={confirmNoticeEmail}
            onCopied={() => setNoticeEmail(null)}
            onRefresh={noticeStale ? () => void prepareNoticeEmail(noticeEmail.candidate, true) : undefined}
          />
        ) : selected ? (
          <SettlementPreviewModal
            key={`preview:${selected.id}`}
            generatePending={isPending}
            loading={!result && !previewError}
            error={previewError}
            onRetry={() => void generateFor(selected, false)}
            hasWorkflow={Boolean(selected.hasWorkflow)}
            revertPending={advance.isPending}
            canWithdraw={canWithdrawCandidate(selected, user)}
            workflowStatus={selected.workflowStatus}
            downloadPending={pdfExporting || paperDownloading}
            result={result}
            selected={selected}
            onClose={close}
            afterClose={restoreFocus}
            onDownload={(kind) => void downloadSelected(selected, kind)}
            onRevert={(note) => revertFor(selected, note)}
            onStartSettlement={() => void prepareNoticeEmail(selected)}
          />
        ) : null}
      </ModalPresence>
    </SettlementPreviewContext.Provider>
  );
}
