import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App, ConfigProvider } from "antd";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IsolatedAntStyles } from "../../../test/IsolatedAntStyles";
import type { QuarantineOverview, QuarantineTestDetail } from "../../../contracts/quarantine";
import { ApiError, requestJson } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import { UiProvider } from "../../state/ui";
import { QuarantineView } from "./QuarantineView";
import type * as Worklist from "./RecordWorklist";
import { emptyTest } from "./shared";

vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestJson: vi.fn(),
}));
vi.mock("../../api/session", () => ({
  useSession: () => ({ data: { user: { id: "admin", role: "admin", roomIds: [] } } }),
}));
vi.mock("../../hooks/useOperationFeedback", () => ({
  useOperationFeedback: () => ({ success: vi.fn(), message: { info: vi.fn() } }),
}));
vi.mock("./RecordWorklist", () => ({
  RecordWorklist: ({ onOpen }: { onOpen: (batchId: string, recordId: string) => void }) => (
    <button type="button" onClick={() => onOpen("batch", "record")}>
      查看检测记录
    </button>
  ),
}));

const batch = {
  id: "batch",
  name: "合成检疫批次",
  sources: [],
  notes: "",
  conclusion: "",
  handling: "",
  updatedAt: "v1",
};
const record = {
  ...emptyTest(batch.id, "parasite", []),
  id: "record",
  notes: "检测记录内容",
  reportFormVersion: 2,
  reportMaterial: "已保存的样品名称",
  updatedAt: "v1",
};
const batchOverview: QuarantineOverview = { item: batch, tests: [record], reports: [], completionReasons: [] };
const recordDetail: QuarantineTestDetail = {
  item: record,
  batch,
  reports: [],
  attachments: [
    {
      id: "attachment",
      testId: record.id,
      name: "原始资料.pdf",
      sampleId: "",
      projectId: "",
      category: "原始记录",
      mime: "application/pdf",
      uploadedBy: { id: "admin", name: "管理员" },
      updatedAt: "2026-12-01T00:00:00",
    },
  ],
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(requestJson).mockReset();
});

function renderWorkspace(content: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <UiProvider>
        <ConfigProvider theme={{ token: { motion: false } }}>
          <App>
            <main style={{ overflowY: "auto" }}>{content}</main>
          </App>
        </ConfigProvider>
      </UiProvider>
    </QueryClientProvider>,
    { wrapper: IsolatedAntStyles },
  );
  return client;
}

function cellText(row: HTMLTableRowElement, name: string) {
  const header = screen.getByRole("columnheader", { name: (label) => label.startsWith(name) }).closest("th")!;
  return row.cells[header.cellIndex].textContent;
}

it.each([false, true])(
  "separates sample and project counts and preserves report identity (reports=%s)",
  async (reports) => {
    const { RecordWorklist } = await vi.importActual<typeof Worklist>("./RecordWorklist");
    vi.mocked(requestJson).mockResolvedValue({
      items: [
        {
          id: "entry",
          batchId: batch.id,
          batchName: batch.name,
          testId: record.id,
          method: "parasite",
          state: "issued",
          sampleCount: 0,
          projectCount: 7,
          suppliers: [],
          ...(reports && { number: "Q20261212", version: 2 }),
        },
      ],
      summary: { total: 1, draft: 0, issued: 1 },
      page: { offset: 0, limit: 20, total: 1 },
    });
    const onOpen = vi.fn();
    renderWorkspace(<RecordWorklist reports={reports} onOpen={onOpen} onNew={vi.fn()} />);
    const open = await screen.findByRole("button", { name: reports ? "查看报告" : "查看检测记录" });
    const row = open.closest("tr")!;
    expect(cellText(row, "样本数")).toBe("0");
    expect(cellText(row, "项目数")).toBe("7");
    if (reports) {
      expect(cellText(row, "报告编号")).toBe("Q20261212");
      expect(cellText(row, "版本")).toBe("第 2 版");
    }
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledWith(batch.id, record.id, ...(reports ? ["entry"] : []));
  },
);

it("shows separate total and issued record counts in the batch list", async () => {
  vi.mocked(requestJson).mockImplementation((url) => {
    const items = String(url).startsWith("/api/quarantine/batches?")
      ? [{ ...batch, recordCount: 3, issuedCount: 0 }]
      : [];
    return Promise.resolve({ items, page: { offset: 0, limit: 20, total: items.length } });
  });
  renderWorkspace(<QuarantineView mode="quarantine-batches" />);
  fireEvent.click(screen.getByRole("tab", { name: "检疫批次列表" }));
  const row = (await screen.findByText(batch.name)).closest("tr")!;
  expect(cellText(row, "检测记录数")).toBe("3");
  expect(cellText(row, "已出具数")).toBe("0");
});

async function openRecord() {
  let recordError: Error | null = null;
  let batchError: Error | null = null;
  vi.mocked(requestJson).mockImplementation((url, init) => {
    if (init?.method) return Promise.reject(new Error(`Unexpected write: ${url}`));
    if (url === "/api/quarantine/batches/batch?view=overview") {
      return batchError ? Promise.reject(batchError) : Promise.resolve(batchOverview);
    }
    if (url === "/api/quarantine/tests/record") {
      return recordError ? Promise.reject(recordError) : Promise.resolve(recordDetail);
    }
    return Promise.reject(new Error(`Unexpected read: ${url}`));
  });
  const client = renderWorkspace(<QuarantineView mode="quarantine-parasite" />);
  fireEvent.click(screen.getByRole("button", { name: "查看检测记录" }));
  await screen.findByText("记录备注：检测记录内容");

  async function failRead(path: string) {
    await act(async () => {
      await client.invalidateQueries({ queryKey: [...queryKeys.quarantine, path], exact: true });
    });
  }
  return {
    setRecordError: (error: Error | null) => (recordError = error),
    setBatchError: (error: Error | null) => (batchError = error),
    refetchRecord: () => failRead("tests/record"),
    refetchBatch: () => failRead("batches/batch?view=overview"),
  };
}

it("retains the same detection with visible recovery after a failed background read", async () => {
  const { setRecordError, refetchRecord } = await openRecord();
  setRecordError(new ApiError("服务暂不可用", 503, {}));
  await refetchRecord();

  expect(await screen.findByText("检测记录详情更新失败，暂显示上次结果")).toBeVisible();
  expect(screen.getByText("记录备注：检测记录内容")).toBeVisible();
  expect(screen.getByRole("button", { name: "编辑检测" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "下载PDF草稿" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "出具报告" })).toBeDisabled();

  setRecordError(null);
  fireEvent.click(screen.getByRole("button", { name: "重试读取检测记录详情" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑检测" })).toBeEnabled());
  expect(screen.queryByText("检测记录详情更新失败，暂显示上次结果")).not.toBeInTheDocument();
});

it("removes denied detail and its confirmation portal while preserving the recovery action", async () => {
  const { setRecordError, refetchRecord, setBatchError, refetchBatch } = await openRecord();
  fireEvent.click(screen.getByRole("button", { name: "出具报告" }));
  expect(await screen.findByRole("dialog", { name: "确认出具检疫报告" })).toBeInTheDocument();

  setRecordError(new ApiError("禁止读取", 403, {}));
  await refetchRecord();
  expect(await screen.findByText("无法读取检测记录详情")).toBeVisible();
  expect(screen.queryByText("记录备注：检测记录内容")).not.toBeInTheDocument();
  expect(screen.queryByText("确认出具检疫报告")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "编辑检测" })).not.toBeInTheDocument();

  setRecordError(null);
  fireEvent.click(screen.getByRole("button", { name: "重试读取检测记录详情" }));
  expect(await screen.findByText("记录备注：检测记录内容")).toBeVisible();

  setBatchError(new ApiError("禁止读取批次", 403, {}));
  await refetchBatch();
  expect(await screen.findByText("无法读取检疫批次详情")).toBeVisible();
  expect(screen.getByRole("button", { name: "重试读取检疫批次详情" })).toBeEnabled();
  expect(screen.queryByText(/合成检疫批次/)).not.toBeInTheDocument();
  expect(screen.queryByText("记录备注：检测记录内容")).not.toBeInTheDocument();
});

it("preserves an open draft and its attachment edits through a permission error and retry", async () => {
  const { setRecordError, refetchRecord } = await openRecord();
  fireEvent.click(screen.getByRole("button", { name: "编辑检测" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "样品名称" }), { target: { value: "未保存的样品" } });
  fireEvent.change(screen.getByRole("textbox", { name: "原始资料.pdf 图注" }), { target: { value: "未保存的图注" } });

  setRecordError(new ApiError("禁止读取", 403, {}));
  await refetchRecord();
  expect(await screen.findByText("无法读取检测记录详情")).toBeVisible();
  expect(screen.queryByDisplayValue("未保存的样品")).not.toBeInTheDocument();
  expect(screen.queryByDisplayValue("未保存的图注")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "保存检测草稿" })).not.toBeInTheDocument();

  setRecordError(null);
  fireEvent.click(screen.getByRole("button", { name: "重试读取检测记录详情" }));
  expect(await screen.findByDisplayValue("未保存的样品")).toBeVisible();
  expect(screen.getByDisplayValue("未保存的图注")).toBeVisible();
  expect(requestJson).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ method: expect.anything() }),
  );
});
