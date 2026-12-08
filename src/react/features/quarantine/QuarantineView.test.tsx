import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App, ConfigProvider } from "antd";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { QuarantineOverview, QuarantineTestDetail } from "../../../contracts/quarantine";
import { ApiError, requestJson } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import { UiProvider } from "../../state/ui";
import { QuarantineView } from "./QuarantineView";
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <UiProvider>
        <ConfigProvider theme={{ token: { motion: false } }}>
          <App>
            <main style={{ overflowY: "auto" }}>
              <QuarantineView mode="quarantine-parasite" />
            </main>
          </App>
        </ConfigProvider>
      </UiProvider>
    </QueryClientProvider>,
  );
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
