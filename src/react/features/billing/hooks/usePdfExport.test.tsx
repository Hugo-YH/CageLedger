import { Profiler, StrictMode, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, downloadFromUrl, getPdfExportJob, startPdfExport, type PdfExportJob } from "../../../api/client";
import { TaskFeedbackContext, type TaskFeedbackApi } from "../../../components/TaskFeedbackContext";
import { usePdfExport } from "./usePdfExport";

vi.mock("../../../api/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  downloadFromUrl: vi.fn(),
  getPdfExportJob: vi.fn(),
  startPdfExport: vi.fn(),
}));

const ready: PdfExportJob = {
  id: "export-1",
  status: "ready",
  completed: 1,
  total: 1,
  filename: "sheet.pdf",
  error: "",
  downloadUrl: "/api/pdf-export-jobs/export-1/download",
};
const payload = { kind: "quantity_sheet" as const, ids: ["sheet-1"] };
const feedback: TaskFeedbackApi = {
  isCurrent: vi.fn(() => true),
  start: vi.fn(() => "task-1"),
  update: vi.fn(),
  complete: vi.fn(),
  fail: vi.fn(),
  dismiss: vi.fn(),
  partial: vi.fn(),
  operations: {
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
  },
};

function wrapper({ children }: { children: ReactNode }) {
  return (
    <StrictMode>
      <TaskFeedbackContext.Provider value={feedback}>{children}</TaskFeedbackContext.Provider>
    </StrictMode>
  );
}

function profiledWrapper(onRender: () => void) {
  return function ProfiledWrapper({ children }: { children: ReactNode }) {
    return (
      <StrictMode>
        <Profiler id="pdf-export" onRender={onRender}>
          <TaskFeedbackContext.Provider value={feedback}>{children}</TaskFeedbackContext.Provider>
        </Profiler>
      </StrictMode>
    );
  };
}

describe("usePdfExport", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.mocked(feedback.start).mockReturnValue("task-1");
    vi.mocked(feedback.isCurrent).mockReturnValue(true);
    vi.mocked(startPdfExport).mockResolvedValue(ready);
  });
  afterEach(() => vi.useRealTimers());

  it("locks immediately, coalesces repeated clicks and downloads only once", async () => {
    let resolveRequest: (job: PdfExportJob) => void = () => {};
    const initialRequest = new Promise<PdfExportJob>((resolve) => {
      resolveRequest = resolve;
    });
    vi.mocked(startPdfExport).mockReturnValue(initialRequest);
    const { result } = renderHook(usePdfExport, { wrapper });
    let first: Promise<PdfExportJob> | undefined;
    act(() => {
      first = result.current.exportPdf(payload);
      expect(result.current.exportPdf(payload)).toBe(first);
    });
    expect(result.current.isExporting).toBe(true);
    await act(async () => {
      resolveRequest(ready);
      await first;
    });
    expect(startPdfExport).toHaveBeenCalledTimes(1);
    expect(downloadFromUrl).toHaveBeenCalledExactlyOnceWith(ready.downloadUrl);
    expect(result.current.job).toEqual(ready);
    expect(result.current.isExporting).toBe(false);
    expect(feedback.complete).toHaveBeenCalledTimes(1);
  });

  it("prepares and downloads an attachment ZIP while keeping PDF progress separate", async () => {
    const archive = {
      ...ready,
      id: "export-zip",
      filename: "attachments.zip",
      downloadUrl: "/api/pdf-export-jobs/export-zip/download",
    };
    const attachmentPayload = { kind: "quantity_paper_attachments" as const, ids: ["sheet-1", "sheet-2"] };
    vi.mocked(startPdfExport).mockResolvedValueOnce({ ...archive, status: "queued", downloadUrl: "" });
    vi.mocked(getPdfExportJob).mockResolvedValueOnce(archive);
    vi.mocked(feedback.start).mockReturnValueOnce("task-zip").mockReturnValueOnce("task-pdf");
    const { result } = renderHook(() => ({ attachments: usePdfExport(), pdf: usePdfExport() }), { wrapper });

    let download: Promise<PdfExportJob> | undefined;
    act(() => {
      download = result.current.attachments.exportPdf(attachmentPayload);
    });
    expect(result.current.attachments.isExporting).toBe(true);
    expect(result.current.pdf.isExporting).toBe(false);
    await act(async () => {
      await result.current.pdf.exportPdf(payload);
    });
    expect(result.current.attachments.isExporting).toBe(true);
    expect(result.current.pdf.job).toEqual(ready);
    expect(downloadFromUrl).toHaveBeenCalledExactlyOnceWith(ready.downloadUrl);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      await download;
    });
    expect(startPdfExport).toHaveBeenNthCalledWith(1, attachmentPayload);
    expect(getPdfExportJob).toHaveBeenCalledExactlyOnceWith(archive.id);
    expect(downloadFromUrl).toHaveBeenNthCalledWith(2, archive.downloadUrl);
    expect(feedback.complete).toHaveBeenNthCalledWith(
      2,
      "task-zip",
      "附件压缩包已生成，下载已开始。",
      "附件压缩包已生成",
    );
    expect(result.current.attachments.isExporting).toBe(false);
    expect(result.current.attachments.job).toEqual(archive);
  });

  it("rejects an attachment job download URL outside the existing job route", async () => {
    const attachmentPayload = {
      kind: "settlement_paper_attachments" as const,
      items: [{ month: "2026-12", pi: "课题组甲", sourceType: "quantity_sheet" }],
    };
    vi.mocked(startPdfExport).mockResolvedValueOnce({
      ...ready,
      downloadUrl: "https://other.example.test/attachments.zip",
    });
    const { result } = renderHook(usePdfExport, { wrapper });

    await act(async () => {
      await expect(result.current.exportPdf(attachmentPayload)).rejects.toThrow("下载链接不可用");
    });
    expect(downloadFromUrl).not.toHaveBeenCalled();
    expect(result.current.isExporting).toBe(false);
  });

  it("releases the initial request lock on failure and permits retry", async () => {
    vi.mocked(startPdfExport).mockRejectedValueOnce(new Error("无法创建导出任务"));
    const { result } = renderHook(usePdfExport, { wrapper });
    await act(async () => {
      await expect(result.current.exportPdf(payload)).rejects.toThrow("无法创建导出任务");
    });
    expect(result.current.isExporting).toBe(false);
    expect(feedback.fail).toHaveBeenCalledWith("task-1", "无法创建导出任务", "PDF 生成失败");
    await act(async () => {
      await result.current.exportPdf(payload);
    });
    expect(startPdfExport).toHaveBeenCalledTimes(2);
    expect(downloadFromUrl).toHaveBeenCalledTimes(1);
  });

  it("recovers twice from isolated temporary poll failures without restarting the export", async () => {
    const waiting = { ...ready, status: "queued" as const, completed: 0, total: 2, downloadUrl: "" };
    const progressed = { ...waiting, status: "rendering" as const, completed: 1 };
    const complete = { ...ready, total: 2, completed: 2 };
    vi.mocked(startPdfExport).mockResolvedValue(waiting);
    vi.mocked(getPdfExportJob)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(progressed)
      .mockRejectedValueOnce(new ApiError("服务暂时不可用", 503, {}))
      .mockResolvedValueOnce(complete);
    const { result } = renderHook(usePdfExport, { wrapper });
    let completion: Promise<PdfExportJob> | undefined;
    await act(async () => {
      completion = result.current.exportPdf(payload);
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(1);
    expect(result.current.isExporting).toBe(true);
    expect(result.current.job).toEqual(waiting);
    expect(feedback.fail).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(2);
    expect(result.current.job).toEqual(progressed);
    expect(feedback.update).toHaveBeenLastCalledWith("task-1", { detail: "已完成 1/2 份。", progress: 50 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
      await completion;
    });
    expect(startPdfExport).toHaveBeenCalledExactlyOnceWith(payload);
    expect(getPdfExportJob).toHaveBeenCalledTimes(4);
    expect(getPdfExportJob).toHaveBeenLastCalledWith(waiting.id);
    expect(downloadFromUrl).toHaveBeenCalledExactlyOnceWith(ready.downloadUrl);
    expect(feedback.fail).not.toHaveBeenCalled();
  });

  it("stops tracking immediately when permission is denied and preserves the last known job", async () => {
    const waiting = { ...ready, status: "queued" as const, downloadUrl: "" };
    const forbidden = new ApiError("没有权限查看此任务", 403, {});
    vi.mocked(startPdfExport).mockResolvedValue(waiting);
    vi.mocked(getPdfExportJob).mockRejectedValue(forbidden);
    const { result } = renderHook(usePdfExport, { wrapper });
    await act(async () => {
      const completion = expect(result.current.exportPdf(payload)).rejects.toBe(forbidden);
      await vi.advanceTimersByTimeAsync(2500);
      await completion;
    });
    expect(result.current.isExporting).toBe(false);
    expect(result.current.job).toEqual(waiting);
    expect(startPdfExport).toHaveBeenCalledTimes(1);
    expect(getPdfExportJob).toHaveBeenCalledExactlyOnceWith(waiting.id);
    expect(feedback.fail).toHaveBeenCalledExactlyOnceWith("task-1", "没有权限查看此任务", "无法读取导出进度");
    expect(downloadFromUrl).not.toHaveBeenCalled();
  });

  it("stops tracking after a second consecutive temporary failure", async () => {
    const waiting = { ...ready, status: "rendering" as const, downloadUrl: "" };
    const unavailable = new ApiError("服务暂时不可用", 503, {});
    vi.mocked(startPdfExport).mockResolvedValue(waiting);
    vi.mocked(getPdfExportJob).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValue(unavailable);
    const { result } = renderHook(usePdfExport, { wrapper });
    await act(async () => {
      const completion = expect(result.current.exportPdf(payload)).rejects.toBe(unavailable);
      await vi.advanceTimersByTimeAsync(3500);
      await completion;
    });
    expect(result.current.isExporting).toBe(false);
    expect(result.current.job).toEqual(waiting);
    expect(startPdfExport).toHaveBeenCalledTimes(1);
    expect(getPdfExportJob).toHaveBeenCalledTimes(2);
    expect(feedback.fail).toHaveBeenCalledExactlyOnceWith("task-1", "服务暂时不可用", "无法读取导出进度");
    expect(downloadFromUrl).not.toHaveBeenCalled();
  });

  it("backs off an unchanged export over one minute and still completes within two seconds", async () => {
    const waiting = { ...ready, status: "queued" as const, completed: 0, total: 10, downloadUrl: "" };
    vi.mocked(startPdfExport).mockResolvedValue(waiting);
    vi.mocked(getPdfExportJob).mockResolvedValue(waiting);
    const { result } = renderHook(usePdfExport, { wrapper });
    let completion: Promise<PdfExportJob> | undefined;
    await act(async () => {
      completion = result.current.exportPdf(payload);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(31);

    vi.mocked(getPdfExportJob).mockResolvedValue(ready);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await completion;
    });
    expect(downloadFromUrl).toHaveBeenCalledExactlyOnceWith(ready.downloadUrl);
  });

  it("keeps the first 500ms poll for short exports and resets after progress", async () => {
    const waiting = { ...ready, status: "rendering" as const, completed: 0, total: 4, downloadUrl: "" };
    const progressed = { ...waiting, completed: 1 };
    vi.mocked(startPdfExport).mockResolvedValue(waiting);
    vi.mocked(getPdfExportJob)
      .mockResolvedValueOnce(waiting)
      .mockResolvedValueOnce(waiting)
      .mockResolvedValueOnce(progressed)
      .mockResolvedValueOnce(ready);
    const { result } = renderHook(usePdfExport, { wrapper });
    let completion: Promise<PdfExportJob> | undefined;
    await act(async () => {
      completion = result.current.exportPdf(payload);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      await completion;
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(4);
    expect(downloadFromUrl).toHaveBeenCalledExactlyOnceWith(ready.downloadUrl);
  });

  it("keeps identical poll results and task feedback stable, then publishes real progress", async () => {
    const waiting = { ...ready, status: "queued" as const, completed: 0, total: 4, downloadUrl: "" };
    const progressed = { ...waiting, completed: 1 };
    const onRender = vi.fn();
    vi.mocked(startPdfExport).mockResolvedValue(waiting);
    vi.mocked(getPdfExportJob)
      .mockResolvedValueOnce({ ...waiting })
      .mockResolvedValueOnce(progressed)
      .mockResolvedValueOnce(ready);
    const { result } = renderHook(usePdfExport, { wrapper: profiledWrapper(onRender) });
    let completion: Promise<PdfExportJob> | undefined;
    await act(async () => {
      completion = result.current.exportPdf(payload);
      await Promise.resolve();
    });
    const initialJob = result.current.job;
    const rendersBeforeDuplicate = onRender.mock.calls.length;
    expect(feedback.update).toHaveBeenCalledExactlyOnceWith("task-1", { detail: "已完成 0/4 份。", progress: 0 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.job).toBe(initialJob);
    expect(onRender).toHaveBeenCalledTimes(rendersBeforeDuplicate);
    expect(feedback.update).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(result.current.job).toMatchObject({ completed: 1, total: 4 });
    expect(result.current.job).not.toBe(initialJob);
    expect(feedback.update).toHaveBeenLastCalledWith("task-1", { detail: "已完成 1/4 份。", progress: 25 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      await completion;
    });
    expect(downloadFromUrl).toHaveBeenCalledExactlyOnceWith(ready.downloadUrl);
  });

  it("resets the interval when the export leaves the queue", async () => {
    const queued = { ...ready, status: "queued" as const, completed: 0, total: 4, downloadUrl: "" };
    const rendering = { ...queued, status: "rendering" as const };
    vi.mocked(startPdfExport).mockResolvedValue(queued);
    vi.mocked(getPdfExportJob)
      .mockResolvedValueOnce(queued)
      .mockResolvedValueOnce(rendering)
      .mockResolvedValueOnce(ready);
    const { result } = renderHook(usePdfExport, { wrapper });
    let completion: Promise<PdfExportJob> | undefined;
    await act(async () => {
      completion = result.current.exportPdf(payload);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      await completion;
    });
    expect(getPdfExportJob).toHaveBeenCalledTimes(3);
    expect(downloadFromUrl).toHaveBeenCalledExactlyOnceWith(ready.downloadUrl);
  });

  it.each([
    { ...ready, status: "failed" as const, error: "生成超时" },
    { ...ready, downloadUrl: "" },
  ])("reports a terminal job error without downloading: $status", async (job) => {
    vi.mocked(startPdfExport).mockResolvedValue(job);
    const { result } = renderHook(usePdfExport, { wrapper });
    await act(async () => {
      await expect(result.current.exportPdf(payload)).rejects.toThrow();
    });
    expect(result.current.isExporting).toBe(false);
    expect(downloadFromUrl).not.toHaveBeenCalled();
    expect(feedback.fail).toHaveBeenCalledTimes(1);
  });

  it("keeps an export running in the background when the page unmounts", async () => {
    vi.mocked(startPdfExport).mockResolvedValue({ ...ready, status: "rendering" });
    vi.mocked(getPdfExportJob).mockResolvedValue(ready);
    const { result, unmount } = renderHook(usePdfExport, { wrapper });
    let completion: Promise<PdfExportJob> | undefined;
    await act(async () => {
      completion = result.current.exportPdf(payload);
      await Promise.resolve();
    });
    expect(result.current.isExporting).toBe(true);
    unmount();
    await vi.advanceTimersByTimeAsync(500);
    await completion;
    expect(downloadFromUrl).toHaveBeenCalledExactlyOnceWith(ready.downloadUrl);
    expect(feedback.complete).toHaveBeenCalledTimes(1);
  });

  it("does not poll an old task after the account changes while waiting", async () => {
    vi.mocked(startPdfExport).mockResolvedValue({ ...ready, status: "rendering" });
    const { result } = renderHook(usePdfExport, { wrapper });
    let completion: Promise<unknown>;
    await act(async () => {
      completion = expect(result.current.exportPdf(payload)).rejects.toMatchObject({ name: "AbortError" });
      await Promise.resolve();
    });
    vi.mocked(feedback.isCurrent).mockReturnValue(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
      await completion;
    });
    expect(getPdfExportJob).not.toHaveBeenCalled();
    expect(downloadFromUrl).not.toHaveBeenCalled();
  });

  it("ignores a ready response arriving from a previous session", async () => {
    let finish!: (job: PdfExportJob) => void;
    vi.mocked(startPdfExport).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { result } = renderHook(usePdfExport, { wrapper });
    let completion: Promise<unknown>;
    await act(async () => {
      completion = expect(result.current.exportPdf(payload)).rejects.toMatchObject({ name: "AbortError" });
      await Promise.resolve();
    });
    vi.mocked(feedback.isCurrent).mockReturnValue(false);
    await act(async () => {
      finish(ready);
      await completion;
    });
    expect(downloadFromUrl).not.toHaveBeenCalled();
    expect(feedback.complete).not.toHaveBeenCalled();
    expect(feedback.fail).not.toHaveBeenCalled();
  });

  it("ignores a previous session's poll failure without unlocking the next session's active export", async () => {
    const waiting = { ...ready, status: "queued" as const, downloadUrl: "" };
    let previousSessionActive = true;
    let owner = { ...feedback, isCurrent: () => previousSessionActive };
    const sessionWrapper = ({ children }: { children: ReactNode }) => (
      <TaskFeedbackContext.Provider value={owner}>{children}</TaskFeedbackContext.Provider>
    );
    let failPoll!: (error: Error) => void;
    let finishNext!: (job: PdfExportJob) => void;
    vi.mocked(getPdfExportJob).mockReturnValueOnce(
      new Promise((_, reject) => {
        failPoll = reject;
      }),
    );
    vi.mocked(startPdfExport)
      .mockResolvedValueOnce(waiting)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishNext = resolve;
        }),
      );
    const { result, rerender } = renderHook(usePdfExport, { wrapper: sessionWrapper });
    let previousCompletion: Promise<unknown> | undefined;
    await act(async () => {
      previousCompletion = expect(result.current.exportPdf(payload)).rejects.toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(500);
    });

    previousSessionActive = false;
    owner = feedback;
    rerender();
    let nextCompletion: Promise<PdfExportJob> | undefined;
    await act(async () => {
      nextCompletion = result.current.exportPdf(payload);
      failPoll(new ApiError("服务暂时不可用", 503, {}));
      await previousCompletion;
    });
    expect(result.current.isExporting).toBe(true);
    expect(result.current.job).toBeNull();
    expect(feedback.fail).not.toHaveBeenCalled();

    await act(async () => {
      finishNext(ready);
      await nextCompletion;
    });
    expect(startPdfExport).toHaveBeenCalledTimes(2);
    expect(getPdfExportJob).toHaveBeenCalledTimes(1);
    expect(downloadFromUrl).toHaveBeenCalledExactlyOnceWith(ready.downloadUrl);
    expect(result.current.isExporting).toBe(false);
  });

  it("keeps the export callback stable during job updates", async () => {
    const { result } = renderHook(usePdfExport, { wrapper });
    const original = result.current.exportPdf;
    await act(async () => {
      await result.current.exportPdf(payload);
    });
    expect(result.current.exportPdf).toBe(original);
  });
});
