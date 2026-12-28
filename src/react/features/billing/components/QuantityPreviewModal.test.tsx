import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { QuantityPreviewModal } from "./QuantityPreviewModal";
import { ApiError } from "../../../api/client";
import type { QuantitySheet } from "../../../api/contracts";
import { createQuantitySheet } from "../../../../domain/quantitySheets";
import { openQuantitySheetsPrint } from "../../../print/quantitySheets";

const { exportPdf, downloadPaper } = vi.hoisted(() => ({ exportPdf: vi.fn(), downloadPaper: vi.fn() }));
vi.mock("../../../hooks/useOperationFeedback", () => ({
  useOperationFeedback: () => ({ info: vi.fn(), error: vi.fn() }),
}));
vi.mock("../hooks/usePdfExport", () => ({ usePdfExport: () => ({ isExporting: false, exportPdf }) }));
vi.mock("../../../api/quantitySheets", () => ({ downloadQuantitySheetPaperAttachment: downloadPaper }));
vi.mock(import("../../../print/quantitySheets"), async (importOriginal) => ({
  ...(await importOriginal()),
  openQuantitySheetsPrint: vi.fn(() => true),
}));
vi.mock("../../../components/ui/Modal", () => ({
  Modal: ({ children, title }: { children: ReactNode; title: ReactNode }) => (
    <section role="dialog">
      <header>{title}</header>
      {children}
    </section>
  ),
}));
vi.mock("../../../components/WorkspaceUi", () => ({ PageSkeleton: () => <div aria-label="详情正在加载" /> }));
afterEach(() => {
  cleanup();
  exportPdf.mockReset();
  downloadPaper.mockReset();
  vi.mocked(openQuantitySheetsPrint).mockClear();
});

it("shows a contextual read failure and retry instead of an endless skeleton", () => {
  const retry = vi.fn();
  render(<QuantityPreviewModal loading={false} error="连接暂时中断" onRetry={retry} onClose={vi.fn()} />);
  expect(screen.getByRole("alert")).toHaveTextContent("连接暂时中断");
  expect(screen.queryByLabelText("详情正在加载")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
  expect(retry).toHaveBeenCalledOnce();
  const actions = within(screen.getByRole("group", { name: "数量统计表预览操作" }));
  expect(actions.getByRole("button", { name: /打\s*印/ })).toBeDisabled();
  expect(actions.getByRole("button", { name: "导出 PDF" })).toBeDisabled();
  expect(actions.getByRole("button", { name: "下载纸质附件" })).toBeDisabled();
});

it("keeps the paper download visible and describes when the loaded sheet has no attachment", () => {
  const sheet = { ...createQuantitySheet("2026-11"), id: "sheet-1", updatedAt: "old", paperAttachment: null };
  const onClose = vi.fn();
  const { rerender } = render(<QuantityPreviewModal loading onClose={onClose} />);
  const actions = within(screen.getByRole("group", { name: "数量统计表预览操作" }));
  const download = actions.getByRole("button", { name: "下载纸质附件" });
  const missingMessage = "该数量统计表未上传纸质附件。";
  expect(download).toBeDisabled();
  expect(screen.queryByText(missingMessage)).not.toBeInTheDocument();

  rerender(<QuantityPreviewModal sheet={sheet} loading={false} onClose={onClose} />);
  expect(download).toBeDisabled();
  expect(download).toHaveAccessibleDescription(missingMessage);
  expect(screen.getByText(missingMessage)).toBeVisible();
  expect(actions.getByRole("button", { name: "导出 PDF" })).toBeEnabled();
  fireEvent.click(download);
  expect(downloadPaper).not.toHaveBeenCalled();
});

it("marks only inferred preview counts, keeping print and PDF requests tied to the original sheet", () => {
  const sheet = createQuantitySheet("2026-11");
  sheet.billingUnit = "animal_day";
  sheet.rows[0].animalCount = 7;
  const original = structuredClone(sheet);
  const view = (inferredCages?: Record<string, number>) => (
    <QuantityPreviewModal sheet={sheet} inferredCages={inferredCages} loading={false} onClose={vi.fn()} />
  );
  const { rerender } = render(view({ "2026-11-01": 7 }));
  const note = "* 为按一只一笼补算的笼数，仅用于饲养运行数据。打印、PDF 和结算仍使用原表。";
  expect(screen.getByText(note)).toBeVisible();
  expect(screen.getByText("7*")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: /打\s*印/ }));
  expect(openQuantitySheetsPrint).toHaveBeenCalledExactlyOnceWith([original]);
  fireEvent.click(screen.getByRole("button", { name: "导出 PDF" }));
  expect(exportPdf).toHaveBeenCalledExactlyOnceWith({
    kind: "quantity_sheet",
    ids: [sheet.id],
    expectedVersions: { [sheet.id]: sheet.updatedAt },
  });
  expect(sheet).toEqual(original);
  rerender(view());
  expect(screen.queryByText(note)).not.toBeInTheDocument();
  expect(screen.queryByText("7*")).not.toBeInTheDocument();
});

it("binds PDF and paper downloads to the reviewed version and requires a fresh preview after a conflict", async () => {
  const sheet = {
    ...createQuantitySheet("2026-11"),
    id: "sheet-1",
    updatedAt: "old",
    paperAttachment: { sheetId: "sheet-1", fileName: "paper.pdf" },
  } as QuantitySheet;
  exportPdf.mockRejectedValue(new ApiError("数量统计表已更新", 409, {}));
  downloadPaper.mockRejectedValue(new ApiError("数量统计表已更新", 409, {}));
  const retry = vi.fn();
  const view = (updatedAt: string) => (
    <QuantityPreviewModal sheet={{ ...sheet, updatedAt }} loading={false} onRetry={retry} onClose={vi.fn()} />
  );
  const { rerender } = render(view(sheet.updatedAt));
  fireEvent.click(screen.getByRole("button", { name: "导出 PDF" }));
  expect(exportPdf).toHaveBeenCalledWith({
    kind: "quantity_sheet",
    ids: [sheet.id],
    expectedVersions: { [sheet.id]: "old" },
  });
  fireEvent.click(await screen.findByRole("button", { name: "重新读取" }));
  expect(retry).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: /打\s*印/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: "导出 PDF" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "下载纸质附件" })).toBeDisabled();

  rerender(view("new"));
  expect(screen.getByRole("button", { name: "导出 PDF" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "下载纸质附件" }));
  expect(downloadPaper).toHaveBeenCalledWith(sheet.id, "new");
  await waitFor(() => expect(screen.getByRole("button", { name: "导出 PDF" })).toBeDisabled());
});
