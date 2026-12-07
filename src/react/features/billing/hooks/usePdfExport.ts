import { useCallback, useEffect, useRef, useState } from "react";

import {
  downloadFromUrl,
  getPdfExportJob,
  startPdfExport,
  type PdfExportJob,
  type PdfExportRequest,
} from "../../../api/client";
import { shouldRetryQuery } from "../../../api/queryClient";
import { useTaskFeedback } from "../../../components/TaskFeedbackContext";

const INITIAL_POLL_INTERVAL_MS = 500;
const MAX_POLL_INTERVAL_MS = 2000;

export function usePdfExport() {
  const mounted = useRef(true);
  const inFlight = useRef<{ promise: Promise<PdfExportJob>; isCurrent: () => boolean } | null>(null);
  const currentJob = useRef<PdfExportJob | null>(null);
  const [job, setJob] = useState<PdfExportJob | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const tasks = useTaskFeedback();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const exportPdf = useCallback(
    (payload: PdfExportRequest) => {
      // Lock before React commits the loading state, including the initial POST.
      if (inFlight.current?.isCurrent()) return inFlight.current.promise;
      if (mounted.current) {
        setIsExporting(true);
        currentJob.current = null;
        setJob(null);
      }
      const assertCurrentSession = () => {
        if (!tasks.isCurrent()) throw new DOMException("会话已改变，已停止接收旧导出结果。", "AbortError");
      };
      const run = async () => {
        assertCurrentSession();
        const attachmentArchive =
          payload.kind === "quantity_paper_attachments" || payload.kind === "settlement_paper_attachments";
        const generated = attachmentArchive ? "附件压缩包已生成" : "PDF 已生成";
        let failureTitle = attachmentArchive ? "附件压缩包生成失败" : "PDF 生成失败";
        const taskId = tasks.start({
          title: attachmentArchive ? "正在整理附件" : "正在生成 PDF",
          detail: exportLabel(payload),
          progress: 0,
        });
        let previousTaskUpdate: { detail: string; progress: number | undefined } | null = null;
        const updateTaskProgress = (next: PdfExportJob) => {
          const update = { detail: progressLabel(next, attachmentArchive), progress: jobProgress(next) };
          if (sameTaskProgress(previousTaskUpdate, update)) return;
          previousTaskUpdate = update;
          tasks.update(taskId, update);
        };
        const updateJob = (next: PdfExportJob) => {
          if (!mounted.current || samePdfExportJob(currentJob.current, next)) return;
          currentJob.current = next;
          setJob(next);
        };
        try {
          let current = await startPdfExport(payload);
          assertCurrentSession();
          let pollInterval = INITIAL_POLL_INTERVAL_MS;
          let pollFailures = 0;
          updateJob(current);
          while (current.status === "queued" || current.status === "rendering") {
            updateTaskProgress(current);
            await wait(pollInterval);
            assertCurrentSession();
            const previous = current;
            try {
              current = await getPdfExportJob(previous.id);
            } catch (error) {
              assertCurrentSession();
              if (!shouldRetryQuery(pollFailures, error)) {
                failureTitle = "无法读取导出进度";
                throw error;
              }
              pollFailures += 1;
              pollInterval = backoffPollInterval(pollInterval);
              continue;
            }
            assertCurrentSession();
            pollFailures = 0;
            pollInterval = nextPollInterval(previous, current, pollInterval);
            updateJob(current);
          }
          if (current.status === "failed") throw new Error(current.error || failureTitle);
          if (
            !current.downloadUrl ||
            (attachmentArchive &&
              current.downloadUrl !== `/api/pdf-export-jobs/${encodeURIComponent(current.id)}/download`)
          ) {
            throw new Error(`${generated}，但下载链接不可用`);
          }
          assertCurrentSession();
          downloadFromUrl(current.downloadUrl);
          tasks.complete(taskId, `${generated}，下载已开始。`, generated);
          return current;
        } catch (error) {
          assertCurrentSession();
          const message = error instanceof Error ? error.message : failureTitle;
          tasks.fail(taskId, message, failureTitle);
          throw error;
        }
      };
      const pending = Promise.resolve()
        .then(run)
        .finally(() => {
          if (inFlight.current?.promise !== pending) return;
          inFlight.current = null;
          if (mounted.current) setIsExporting(false);
        });
      inFlight.current = { promise: pending, isCurrent: tasks.isCurrent };
      return pending;
    },
    [tasks],
  );

  return {
    exportPdf,
    job,
    isExporting,
  };
}

function samePdfExportJob(previous: PdfExportJob | null, next: PdfExportJob) {
  return Boolean(
    previous &&
    previous.id === next.id &&
    previous.status === next.status &&
    previous.completed === next.completed &&
    previous.total === next.total &&
    previous.filename === next.filename &&
    previous.error === next.error &&
    previous.downloadUrl === next.downloadUrl,
  );
}

function sameTaskProgress(
  previous: { detail: string; progress: number | undefined } | null,
  next: { detail: string; progress: number | undefined },
) {
  return previous?.detail === next.detail && previous.progress === next.progress;
}

function nextPollInterval(previous: PdfExportJob, current: PdfExportJob, interval: number) {
  if (previous.status !== current.status || previous.completed !== current.completed) return INITIAL_POLL_INTERVAL_MS;
  return backoffPollInterval(interval);
}

function backoffPollInterval(interval: number) {
  return Math.min(interval * 2, MAX_POLL_INTERVAL_MS);
}

export function settlementExportProgress(completed = 0, total = 0) {
  return total > 1 ? `正在导出 ${completed}/${total}` : "PDF 正在生成，完成后自动下载。";
}

function exportLabel(payload: PdfExportRequest) {
  if (payload.kind === "billing_statement") return "正在汇总结算单数据。";
  if (payload.kind === "quantity_paper_attachments") return `正在整理 ${payload.ids.length} 张数量统计表的附件。`;
  if (payload.kind === "settlement_paper_attachments") return `正在整理 ${payload.items.length} 项饲养费结算附件。`;
  return payload.ids.length > 1 ? `正在生成 ${payload.ids.length} 份数量统计表。` : "正在生成数量统计表。";
}

function progressLabel(job: PdfExportJob, attachmentArchive: boolean) {
  if (attachmentArchive) {
    return job.total > 1 ? `已处理 ${job.completed}/${job.total} 项。` : "正在整理附件并生成 ZIP。";
  }
  return job.total > 1 ? `已完成 ${job.completed}/${job.total} 份。` : "正在排版并生成文件。";
}

function jobProgress(job: PdfExportJob) {
  return job.total > 1 ? Math.round((job.completed / job.total) * 100) : undefined;
}

function wait(delay: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, delay));
}
