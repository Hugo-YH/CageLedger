import { StyleProvider } from "@ant-design/cssinjs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ModalProps } from "antd";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type {
  ReceptionCertificateAttachment,
  ReceptionRecognitionRun,
  ReceptionRecord,
  ReceptionRegistrationResponse,
} from "../../../contracts/reception";
import { requestJson, requestMultipart } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import { AntdProvider } from "../../components/ui";
import type * as UiModule from "../../components/ui";
import { UiProvider } from "../../state/ui";
import { newCertificateLine } from "./certificateDraft";
import { ReceptionCertificateDrawer } from "./ReceptionCertificateDrawer";

vi.mock("../../api/client", () => ({ requestJson: vi.fn(), requestDownload: vi.fn(), requestMultipart: vi.fn() }));
vi.mock("../../api/session", () => ({
  useSession: () => ({ data: { user: { id: "admin", role: "admin", roomIds: [] } } }),
}));
vi.mock("../../components/ui", async (load) => {
  const actual = await load<typeof UiModule>();
  return {
    ...actual,
    Modal: ({ children, title, footer }: ModalProps) => (
      <section role="dialog" aria-label={String(title)}>
        {children}
        {typeof footer === "function" ? null : footer}
      </section>
    ),
  };
});

const operationFeedback = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => operationFeedback }));

const record: ReceptionRecord = {
  id: "b1",
  batchId: "b1",
  batchNo: "BATCH-1",
  purchaseOrderNo: "PO-1",
  iacuc: "Z1",
  pi: "甲",
  owner: "乙",
  project: "项目",
  funding: "经费",
  fundCode: "F1",
  projectEndDate: "2027-01-01",
  strain: "ICR",
  specification: "8周",
  sex: "雌雄",
  roomName: "8014",
  supplier: "预约供应商",
  updatedAt: "batch-v1",
  quantity: 8,
  receiptDates: ["2026-11-01"],
  receipts: [
    { id: "receipt-1", actualReceiptDate: "2026-11-01" },
    { id: "receipt-2", actualReceiptDate: "2026-11-02" },
  ],
  projectMatched: true,
  warnings: [],
  source: { batchUpdatedAt: "batch-v1", applicationUpdatedAt: "a1", applicationSource: "汇总表" },
};
const attachment: ReceptionCertificateAttachment = {
  id: "a1",
  batchId: "b1",
  name: "合格证.pdf",
  size: 100,
  sha256: "hash",
  pageCount: 2,
  createdAt: "2026-11-01",
  createdBy: "管理员",
  fileUrl: "/api/receptions/b1/certificates/a1/file",
  previewUrl: "/api/receptions/b1/certificates/a1/preview",
};
let client: QueryClient;
let detail: ReceptionRegistrationResponse;
let saved: ReturnType<typeof vi.fn<() => void>>;

function view(children?: ReactNode, styleContainer: HTMLElement = document.createElement("div")) {
  // Keep the generated component styles out of jsdom's accessibility queries.
  return (
    <StyleProvider container={styleContainer}>
      <QueryClientProvider client={client}>
        <UiProvider>
          <AntdProvider>
            {children ?? <ReceptionCertificateDrawer record={record} onClose={vi.fn()} onSaved={saved} />}
          </AntdProvider>
        </UiProvider>
      </QueryClientProvider>
    </StyleProvider>
  );
}
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  detail = {
    batch: record,
    applicationVersion: "app-v1",
    registration: null,
    attachments: [attachment],
    runs: [],
    canWrite: true,
  };
  saved = vi.fn();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.mocked(requestJson).mockReset();
  vi.mocked(requestMultipart).mockReset();
  vi.mocked(requestJson).mockImplementation((url, init) => {
    if (String(url).endsWith("/registration") && !init?.method) return Promise.resolve(detail);
    if (init?.method === "PUT")
      return Promise.resolve({ registration: { id: "registration-1", updatedAt: "registration-v1" } });
    throw new Error(`Unexpected request ${url}`);
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function completedRun(quantity: number | null = null): ReceptionRecognitionRun {
  return {
    id: "run-1",
    attachmentId: "a1",
    batchId: "b1",
    status: "completed",
    sourceBatchUpdatedAt: "batch-v1",
    createdAt: "now",
    updatedAt: "now",
    error: "",
    model: "test",
    result: {
      lines: [
        {
          ...newCertificateLine("a1"),
          runId: "run-1",
          certificateNo: "CERT-1",
          certificateStrain: "ICR 原文",
          grade: "SPF",
          supplier: "证载供应商",
          sex: "雄性",
          quantity,
        },
      ],
      warnings: ["请核对数量"],
    },
  };
}
function saveCurrentLines(lines = completedRun(2).result!.lines) {
  detail = {
    ...detail,
    registration: {
      id: "reg-1",
      batchId: "b1",
      updatedAt: "reg-v1",
      sourceBatchUpdatedAt: "batch-v1",
      applicationVersion: "app-v1",
      confirmedAt: "2026-11-01",
      confirmedBy: "管理员",
      lines,
      warnings: [],
    },
  };
}
function mockRecognition(loader: () => Promise<{ run: ReceptionRecognitionRun }>) {
  const regular = vi.mocked(requestJson).getMockImplementation()!;
  vi.mocked(requestJson).mockImplementation((url, init) =>
    String(url).endsWith("/recognize") ? loader() : regular(url, init),
  );
}
async function approveReplacement() {
  await screen.findAllByText("替换本附件的编辑明细？");
  fireEvent.click(screen.getByRole("button", { name: "重新识别并替换" }));
}

it("automatically uploads and recognizes a selected PDF, prefills every certificate line and waits for human save", async () => {
  detail = { ...detail, attachments: [] };
  const run = completedRun();
  run.result!.lines.push({
    ...run.result!.lines[0],
    id: "second",
    certificateIndex: 2,
    certificateLineIndex: 2,
    certificateNo: "CERT-2",
    quantity: 4,
  });
  let finishUpload: (value: { attachment: ReceptionCertificateAttachment; reused: boolean }) => void = () => {};
  vi.mocked(requestMultipart).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishUpload = resolve;
      }),
  );
  mockRecognition(() => Promise.resolve({ run }));
  render(
    view(
      <ReceptionCertificateDrawer
        record={record}
        initialFile={new File(["%PDF"], "合格证.pdf", { type: "application/pdf" })}
        onClose={vi.fn()}
        onSaved={saved}
      />,
    ),
  );
  await screen.findByText("正在上传合格证原件…");
  expect(screen.getByRole("radio", { name: "自动筛选合格证页" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "全部页面" })).toBeDisabled();
  detail = { ...detail, attachments: [attachment] };
  await act(() => Promise.resolve().then(() => finishUpload({ attachment, reused: false })));
  expect(await screen.findByRole("textbox", { name: "明细1 合格证编号" })).toHaveValue("CERT-1");
  expect(screen.getByRole("textbox", { name: "明细2 合格证编号" })).toHaveValue("CERT-2");
  expect(screen.getByRole("spinbutton", { name: "明细1 证载数量" })).toHaveValue("");
  expect(screen.getByRole("img", { name: "合格证.pdf 首页原图" })).toHaveAttribute("src", attachment.previewUrl);
  expect(screen.getByRole("link", { name: "下载" })).toHaveAttribute("href", attachment.fileUrl);
  expect(requestMultipart).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(
      vi.mocked(requestJson).mock.calls.filter(([url, init]) => String(url).endsWith("/registration") && !init?.method),
    ).toHaveLength(2),
  );
  const recognitionCalls = vi.mocked(requestJson).mock.calls.filter(([url]) => String(url).endsWith("/recognize"));
  expect(recognitionCalls).toHaveLength(1);
  expect(JSON.parse(String(recognitionCalls[0][1]?.body))).toMatchObject({ includeAllPages: false });
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "采用识别结果" })).not.toBeInTheDocument();
  expect(screen.queryByRole("spinbutton", { name: "明细2 证件序号" })).not.toBeInTheDocument();
  fireEvent.click(screen.getAllByText("高级信息：来源原件与证件序号")[1]);
  expect(screen.getByRole("spinbutton", { name: "明细2 证件序号" })).toHaveValue("2");
  expect(screen.getByRole("spinbutton", { name: "明细2 证内行号" })).toHaveValue("2");
  expect(requestJson).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "PUT" }));
});

it("uploads an image original unchanged and recognizes it without automatically confirming registration", async () => {
  detail = { ...detail, attachments: [] };
  const original = new File(["original-image"], "合格证.png", { type: "image/png" });
  const imageAttachment = { ...attachment, name: original.name, pageCount: 1 };
  vi.mocked(requestMultipart).mockImplementation(() => {
    detail = { ...detail, attachments: [imageAttachment] };
    return Promise.resolve({ attachment: imageAttachment, reused: false });
  });
  mockRecognition(() => Promise.resolve({ run: completedRun(2) }));
  render(view(<ReceptionCertificateDrawer record={record} initialFile={original} onClose={vi.fn()} onSaved={saved} />));
  await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  expect(requestMultipart).toHaveBeenCalledOnce();
  expect(vi.mocked(requestMultipart).mock.calls[0][1].get("file")).toBe(original);
  expect(screen.getByRole("img", { name: "合格证.png 首页原图" })).toHaveAttribute("src", imageAttachment.previewUrl);
  expect(requestJson).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "PUT" }));
});

it("refreshes uploaded evidence once after automatic recognition fails, without an intermediate detail request", async () => {
  detail = { ...detail, attachments: [] };
  vi.mocked(requestMultipart).mockImplementation(() => {
    detail = { ...detail, attachments: [attachment] };
    return Promise.resolve({ attachment, reused: false });
  });
  let failRecognition: (reason: Error) => void = () => {};
  mockRecognition(
    () =>
      new Promise((_, reject) => {
        failRecognition = reject;
      }),
  );
  render(
    view(
      <ReceptionCertificateDrawer
        record={record}
        initialFile={new File(["%PDF"], "合格证.pdf", { type: "application/pdf" })}
        onClose={vi.fn()}
        onSaved={saved}
      />,
    ),
  );
  await screen.findByText("正在识别合格证，完成后自动预填…");
  const detailReads = () =>
    vi.mocked(requestJson).mock.calls.filter(([url, init]) => String(url).endsWith("/registration") && !init?.method);
  expect(detailReads()).toHaveLength(1);
  await act(() => Promise.resolve().then(() => failRecognition(new Error("recognition offline"))));
  await screen.findByText("recognition offline");
  await waitFor(() => expect(detailReads()).toHaveLength(2));
  expect(screen.getByRole("link", { name: "下载" })).toHaveAttribute("href", attachment.fileUrl);
  expect(screen.getByRole("button", { name: "识别" })).toBeEnabled();
});

it("refreshes a reused upload when replacement is declined and preserves its existing draft", async () => {
  saveCurrentLines();
  vi.mocked(requestMultipart).mockResolvedValue({ attachment, reused: true });
  render(view());
  await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  fireEvent.change(screen.getByLabelText("上传合格证文件"), {
    target: { files: [new File(["%PDF"], "合格证.pdf", { type: "application/pdf" })] },
  });
  await screen.findAllByText("替换本附件的编辑明细？");
  expect(
    vi.mocked(requestJson).mock.calls.filter(([url, init]) => String(url).endsWith("/registration") && !init?.method),
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "保留当前明细" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "上传" })).toBeEnabled());
  expect(
    vi.mocked(requestJson).mock.calls.filter(([url, init]) => String(url).endsWith("/registration") && !init?.method),
  ).toHaveLength(2);
  expect(vi.mocked(requestJson).mock.calls.some(([url]) => String(url).endsWith("/recognize"))).toBe(false);
  expect(screen.getByRole("textbox", { name: "明细1 合格证编号" })).toHaveValue("CERT-1");
  expect(
    client.getQueryData<ReceptionRegistrationResponse>(queryKeys.receptionRegistration("b1"))?.attachments,
  ).toEqual([attachment]);
});

it("omits the generic prefill notice and read-only comparison while keeping relevant highlighted differences", async () => {
  detail.batch = {
    ...record,
    warnings: ["数量、性别、规格来自预约预填，需核对实际到货；合格证资料待补录", "证号需核对原件"],
  };
  detail.runs = [completedRun(7)];
  render(view());
  await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  const warningPanel = screen.getByRole("button", { name: /识别核对提示/ });
  expect(warningPanel).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(warningPanel);
  expect(screen.getByText("证号需核对原件")).toBeVisible();
  expect(screen.queryByText(/数量、性别、规格来自预约预填/)).not.toBeInTheDocument();
  expect(screen.queryByText("原预约与接收记录（只读对照）")).not.toBeInTheDocument();
  expect(document.querySelector(".ant-descriptions")).not.toBeInTheDocument();
  expect(document.querySelectorAll("mark").length).toBeGreaterThan(0);
  expect(vi.mocked(requestJson).mock.calls.every(([, init]) => !init?.method)).toBe(true);
});

it("preserves drafts on failure, reuses unknown requests and saves directly with acknowledged true after validation", async () => {
  let recognitionCount = 0;
  mockRecognition(() => {
    recognitionCount += 1;
    if (recognitionCount === 1) return Promise.reject(new Error("network interrupted"));
    return Promise.resolve({ run: completedRun() });
  });
  render(view());
  await screen.findByText("识别明细");
  fireEvent.click(screen.getByRole("button", { name: "添加手工明细" }));
  const manualNumber = screen.getByRole("textbox", { name: "明细1 合格证编号" });
  fireEvent.change(manualNumber, { target: { value: "KEEP-MY-DRAFT" } });
  const recognize = screen.getByRole("button", { name: "识别" });
  fireEvent.click(recognize);
  await screen.findAllByText("替换本附件的编辑明细？");
  const keep = screen.getByRole("button", { name: "保留当前明细" });
  fireEvent.click(keep);
  await waitFor(() => expect(keep).not.toBeInTheDocument());
  expect(recognitionCount).toBe(0);
  fireEvent.click(recognize);
  await approveReplacement();
  await screen.findByText("network interrupted");
  expect(manualNumber).toBeInTheDocument();
  expect(manualNumber).toHaveValue("KEEP-MY-DRAFT");
  fireEvent.click(recognize);
  await approveReplacement();
  expect(await screen.findByDisplayValue("CERT-1")).toHaveAccessibleName("明细1 合格证编号");
  const calls = vi.mocked(requestJson).mock.calls.filter(([url]) => String(url).endsWith("/recognize"));
  expect(JSON.parse(String(calls[0][1]?.body)).requestId).toBe(JSON.parse(String(calls[1][1]?.body)).requestId);
  expect(JSON.parse(String(calls[1][1]?.body)).includeAllPages).toBe(false);
  const amount = screen.getByRole("spinbutton", { name: "明细1 证载数量" });
  const save = screen.getByRole("button", { name: "核对并保存" });
  for (const quantity of ["", "0", "1.5"]) {
    fireEvent.change(amount, { target: { value: quantity } });
    expect(amount).toHaveValue(quantity);
    fireEvent.click(save);
    expect(await screen.findByText("数量须为正整数；未知数量请核对原图后填写，0 行请删除")).toBeInTheDocument();
    expect(requestJson).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "PUT" }));
  }
  fireEvent.change(amount, { target: { value: "5" } });
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  const payload = JSON.parse(
    String(vi.mocked(requestJson).mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body),
  );
  expect(payload).toMatchObject({
    expectedBatchUpdatedAt: "batch-v1",
    expectedRegistrationUpdatedAt: null,
    expectedApplicationVersion: "app-v1",
    acknowledged: true,
    lines: [{ certificateNo: "CERT-1", certificateStrain: "ICR 原文", quantity: 5, runId: "run-1" }],
  });
  expect(detail.batch.strain).toBe("ICR");
});

it("appends a newly uploaded PDF without replacing another attachment's saved lines", async () => {
  saveCurrentLines();
  const second = { ...attachment, id: "a2", name: "第二份.pdf" };
  const run = completedRun(3);
  run.attachmentId = "a2";
  run.result!.lines = run.result!.lines.map((line) => ({ ...line, attachmentId: "a2", certificateNo: "SECOND" }));
  vi.mocked(requestMultipart).mockImplementation(() => {
    detail = { ...detail, attachments: [attachment, second] };
    return Promise.resolve({ attachment: second, reused: false });
  });
  mockRecognition(() => Promise.resolve({ run }));
  render(view());
  await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  fireEvent.change(screen.getByRole("textbox", { name: "明细1 合格证编号" }), { target: { value: "KEEP-EDIT" } });
  fireEvent.change(screen.getByLabelText("上传合格证文件"), {
    target: { files: [new File(["%PDF"], "第二份.pdf", { type: "application/pdf" })] },
  });
  expect(await screen.findByRole("textbox", { name: "明细2 合格证编号" })).toHaveValue("SECOND");
  expect(screen.getByRole("textbox", { name: "明细1 合格证编号" })).toHaveValue("KEEP-EDIT");
  expect(screen.queryAllByText("替换本附件的编辑明细？")).toHaveLength(0);
});

it("uses the selected all-pages mode for an uploaded PDF and shows its returned candidate page range", async () => {
  const run = completedRun(3);
  run.result!.pageSelection = { totalPages: 4, selectedPages: [1, 2, 3, 4], skippedPhotoPages: [], mode: "all" };
  vi.mocked(requestMultipart).mockResolvedValue({ attachment, reused: true });
  mockRecognition(() => Promise.resolve({ run }));
  render(view());
  await screen.findByRole("radio", { name: "全部页面" });
  fireEvent.click(screen.getByRole("radio", { name: "全部页面" }));
  fireEvent.change(screen.getByLabelText("上传合格证文件"), {
    target: { files: [new File(["%PDF"], "合格证.pdf", { type: "application/pdf" })] },
  });
  await screen.findByText("送识别页码：第 1、2、3、4 页。");
  expect(screen.getByText("未跳过疑似照片页。")).toBeInTheDocument();
  expect(screen.queryByText("旧识别结果仅包含首页")).not.toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "全部页面" })).toBeChecked();
  const calls = vi.mocked(requestJson).mock.calls.filter(([url]) => String(url).endsWith("/recognize"));
  expect(JSON.parse(String(calls[0][1]?.body))).toMatchObject({ includeAllPages: true });
  expect(requestJson).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "PUT" }));
});

it("retries an uncertain recognition with its original mode and request ID but creates a new request after changing mode", async () => {
  mockRecognition(() => Promise.reject(new Error("network interrupted")));
  render(view());
  await screen.findByRole("radio", { name: "全部页面" });
  fireEvent.click(screen.getByRole("radio", { name: "全部页面" }));
  fireEvent.click(screen.getByRole("button", { name: "识别" }));
  await screen.findByText("network interrupted");
  fireEvent.click(screen.getByRole("button", { name: "识别" }));
  await waitFor(() => {
    expect(vi.mocked(requestJson).mock.calls.filter(([url]) => String(url).endsWith("/recognize"))).toHaveLength(2);
    expect(screen.getByRole("button", { name: "识别" })).toBeEnabled();
  });
  fireEvent.click(screen.getByRole("radio", { name: "自动筛选合格证页" }));
  fireEvent.click(screen.getByRole("button", { name: "识别" }));
  await waitFor(() => {
    expect(vi.mocked(requestJson).mock.calls.filter(([url]) => String(url).endsWith("/recognize"))).toHaveLength(3);
  });
  const requests = vi
    .mocked(requestJson)
    .mock.calls.filter(([url]) => String(url).endsWith("/recognize"))
    .map(([, init]) => JSON.parse(String(init?.body)));
  expect(requests[0].includeAllPages).toBe(true);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[2].includeAllPages).toBe(false);
  expect(requests[2].requestId).not.toBe(requests[0].requestId);
});

it("shows the selected attachment's latest page metadata and restores its recognition mode without new requests", async () => {
  const firstRun = completedRun(3);
  firstRun.result!.pageSelection = { totalPages: 4, selectedPages: [1, 2], skippedPhotoPages: [3, 4], mode: "auto" };
  const second = { ...attachment, id: "a2", name: "第二份.pdf", pageCount: 3 };
  const secondRun = {
    ...completedRun(4),
    id: "run-2",
    attachmentId: "a2",
    result: {
      lines: [],
      warnings: [],
      pageSelection: { totalPages: 3, selectedPages: [1, 2, 3], skippedPhotoPages: [], mode: "all" as const },
    },
  };
  detail = { ...detail, attachments: [{ ...attachment, pageCount: 4 }, second], runs: [firstRun, secondRun] };
  render(view());
  await screen.findByText("送识别页码：第 1、2 页。");
  expect(screen.getByText("疑似照片跳过页码：第 3、4 页。")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "自动筛选合格证页" })).toBeChecked();
  expect(screen.getByRole("img", { name: "合格证.pdf 首页原图" })).toHaveAttribute("src", attachment.previewUrl);
  expect(screen.getByText(/此处仅预览首页/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "全部页面" }));
  const sourceSelect = screen.getByRole("combobox", { name: "选择合格证原件" });
  fireEvent.mouseDown(sourceSelect);
  fireEvent.click(screen.getByText("第二份.pdf（3 页）"));
  await screen.findByText("送识别页码：第 1、2、3 页。");
  expect(screen.queryByText("疑似照片跳过页码：第 3、4 页。")).not.toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "全部页面" })).toBeChecked();
  fireEvent.click(screen.getByRole("radio", { name: "自动筛选合格证页" }));
  fireEvent.mouseDown(sourceSelect);
  fireEvent.click(screen.getByText("合格证.pdf（4 页）"));
  await screen.findByText("送识别页码：第 1、2 页。");
  expect(screen.getByRole("radio", { name: "全部页面" })).toBeChecked();
  expect(requestJson).not.toHaveBeenCalledWith(expect.stringContaining("/recognize"), expect.anything());
});

it.each([1, 2])(
  "shows the old first-page-only recognition warning only for multi-page PDFs (%i pages)",
  async (pageCount) => {
    detail = { ...detail, attachments: [{ ...attachment, pageCount }], runs: [completedRun(3)] };
    render(view());
    await screen.findByRole("textbox", { name: "明细1 合格证编号" });
    if (pageCount > 1) expect(screen.getByText("旧识别结果仅包含首页")).toBeInTheDocument();
    else expect(screen.queryByText("旧识别结果仅包含首页")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "自动筛选合格证页" })).toBeChecked();
    expect(requestJson).not.toHaveBeenCalledWith(expect.stringContaining("/recognize"), expect.anything());
  },
);

it("keeps a saved draft when recognition returns no lines", async () => {
  saveCurrentLines();
  const run = completedRun();
  run.result!.lines = [];
  mockRecognition(() => Promise.resolve({ run }));
  render(view());
  await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  fireEvent.click(screen.getByRole("button", { name: "识别" }));
  await approveReplacement();
  await screen.findByText("未识别到可登记明细，原有草稿已保留。请核对原件后重试或手工填写。");
  expect(screen.getByRole("textbox", { name: "明细1 合格证编号" })).toHaveValue("CERT-1");
});

it("shows shared certificate fields once and saves both sex rows without changing their source or receipt links", async () => {
  const male = { ...completedRun(13).result!.lines[0], id: "male", certificateLineIndex: 1, receiptId: "receipt-1" };
  const female = { ...male, id: "female", sex: "雌性", quantity: 8, certificateLineIndex: 2, receiptId: "receipt-2" };
  saveCurrentLines([male, female]);
  render(view());
  const number = await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  expect(screen.queryByRole("textbox", { name: "明细2 合格证编号" })).not.toBeInTheDocument();
  expect(screen.getByRole("spinbutton", { name: "明细1 证载数量" })).toHaveValue("13");
  expect(screen.getByRole("spinbutton", { name: "明细2 证载数量" })).toHaveValue("8");
  expect(screen.getByText("合计 21 只")).toBeInTheDocument();
  number.focus();
  fireEvent.change(number, { target: { value: "CERT-CORRECTED" } });
  expect(number).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "核对并保存" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  const payload = JSON.parse(
    String(vi.mocked(requestJson).mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body),
  );
  expect(payload.lines).toEqual([
    expect.objectContaining({
      id: "male",
      certificateNo: "CERT-CORRECTED",
      sex: "雄性",
      quantity: 13,
      runId: "run-1",
      receiptId: "receipt-1",
      certificateLineIndex: 1,
    }),
    expect.objectContaining({
      id: "female",
      certificateNo: "CERT-CORRECTED",
      sex: "雌性",
      quantity: 8,
      runId: "run-1",
      receiptId: "receipt-2",
      certificateLineIndex: 2,
    }),
  ]);
});

it("adds an editable sex row within the same certificate without duplicating its quantity", async () => {
  saveCurrentLines();
  render(view());
  await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  fireEvent.click(screen.getByRole("button", { name: "补充性别和数量" }));
  expect(screen.queryByRole("textbox", { name: "明细2 合格证编号" })).not.toBeInTheDocument();
  expect(screen.getByRole("spinbutton", { name: "明细2 证载数量" })).toHaveValue("");
  expect(screen.getByText("合计待确认")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("spinbutton", { name: "明细2 证载数量" }), { target: { value: "8" } });
  expect(screen.getByText("合计 10 只")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "删除明细2" }));
  expect(screen.queryByRole("spinbutton", { name: "明细2 证载数量" })).not.toBeInTheDocument();
  expect(screen.getByText("合计 2 只")).toBeInTheDocument();
});

it("adds a manual certificate and deletes it only after confirmation while preserving another edited draft", async () => {
  saveCurrentLines();
  // Popconfirm hides its retained portal through the generated stylesheet.
  // Attach it to the test's render container so cleanup also removes the CSS.
  const styles = document.createElement("div");
  const { container } = render(view(undefined, styles));
  container.appendChild(styles);
  const number = await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  const notes = screen.getByLabelText("明细1 登记备注");
  const quantity = screen.getByLabelText("明细1 证载数量");
  fireEvent.change(number, { target: { value: "KEEP-EDIT" } });
  fireEvent.change(notes, { target: { value: "保留核对备注" } });
  fireEvent.change(quantity, { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "添加手工明细" }));
  const addedNumber = screen.getByLabelText("明细2 合格证编号");
  expect(addedNumber).toHaveValue("");
  expect(screen.getByLabelText("明细2 证载数量")).toHaveValue("");
  expect(screen.getByText("未知")).toBeVisible();
  expect(screen.getAllByRole("spinbutton", { name: /证载数量/ })).toHaveLength(2);

  const remove = screen.getByLabelText("删除合格证2");
  expect(remove).toHaveRole("button");
  expect(remove).toHaveTextContent("删除合格证");
  fireEvent.click(remove);
  let confirmation = await screen.findByRole("tooltip");
  await waitFor(() => expect(within(confirmation).getByText("删除这张合格证的登记明细？")).toBeVisible());
  expect(addedNumber).toBeVisible();
  fireEvent.click(within(confirmation).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
  expect(addedNumber).toBeVisible();
  expect(requestJson).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "PUT" }));

  fireEvent.click(remove);
  confirmation = await screen.findByRole("tooltip");
  fireEvent.click(within(confirmation).getByRole("button", { name: "删除" }));
  await waitFor(() => expect(screen.queryByLabelText("明细2 合格证编号")).not.toBeInTheDocument());
  expect(number).toBeInTheDocument();
  expect(number).toHaveValue("KEEP-EDIT");
  expect(notes).toBeInTheDocument();
  expect(notes).toHaveValue("保留核对备注");
  expect(quantity).toBeInTheDocument();
  expect(quantity).toHaveValue("5");
  expect(screen.getAllByRole("button", { name: /^删除合格证\d+$/ })).toHaveLength(1);
  expect(requestJson).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "PUT" }));

  fireEvent.click(screen.getByRole("button", { name: "核对并保存" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  const payload = JSON.parse(
    String(vi.mocked(requestJson).mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body),
  );
  expect(payload.lines).toEqual([
    expect.objectContaining({ certificateNo: "KEEP-EDIT", notes: "保留核对备注", quantity: 5, runId: "run-1" }),
  ]);
}, 15_000);

it("deletes every sex row in the selected certificate group and preserves another group with the same source index", async () => {
  const male = { ...completedRun(13).result!.lines[0], id: "male", certificateLineIndex: 1, receiptId: "receipt-1" };
  const female = { ...male, id: "female", sex: "雌性", quantity: 8, certificateLineIndex: 2, receiptId: "receipt-2" };
  const other = { ...male, id: "other", certificateNo: "OTHER-CERT", quantity: 4, certificateLineIndex: 3 };
  saveCurrentLines([male, other, female]);
  render(view());
  // Resolve each row by its label, then verify the role on that control.
  // Looking up every textbox in the three editors per assertion is expensive.
  function field(name: string, role = "textbox") {
    const control = screen.getByLabelText(name);
    expect(control).toHaveRole(role);
    return control;
  }
  expect(await screen.findByLabelText("明细1 合格证编号")).toHaveRole("textbox");
  expect(field("明细1 证载数量", "spinbutton")).toHaveValue("13");
  expect(field("明细3 证载数量", "spinbutton")).toHaveValue("8");
  expect(field("明细2 合格证编号")).toHaveValue("OTHER-CERT");
  fireEvent.change(field("明细2 登记规格"), { target: { value: "保留修改规格" } });

  fireEvent.click(field("删除合格证1", "button"));
  const confirmation = await screen.findByRole("tooltip");
  expect(screen.getByText("合计 21 只")).toBeInTheDocument();
  expect(requestJson).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "PUT" }));
  fireEvent.click(within(confirmation).getByRole("button", { name: "删除" }));
  await waitFor(() => expect(screen.getAllByLabelText(/证载数量/)).toHaveLength(1));
  expect(field("明细1 合格证编号")).toHaveValue("OTHER-CERT");
  expect(field("明细1 登记规格")).toHaveValue("保留修改规格");
  expect(field("明细1 证载数量", "spinbutton")).toHaveValue("4");
  expect(screen.queryByText("合计 21 只")).not.toBeInTheDocument();
  expect(requestJson).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "PUT" }));

  fireEvent.click(screen.getByRole("button", { name: "核对并保存" }));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  const payload = JSON.parse(
    String(vi.mocked(requestJson).mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body),
  );
  expect(payload.lines).toEqual([
    expect.objectContaining({
      ...other,
      specification: "保留修改规格",
    }),
  ]);
});

it("discards a late recognition response after closing and prevents duplicate recognition clicks", async () => {
  let finish: (value: { run: ReceptionRecognitionRun }) => void = () => {};
  mockRecognition(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const onClose = vi.fn();
  render(view(<ReceptionCertificateDrawer record={record} onClose={onClose} onSaved={saved} />));
  await screen.findByText("识别明细");
  const recognize = screen.getByRole("button", { name: "识别" });
  fireEvent.click(recognize);
  fireEvent.click(recognize);
  await screen.findByText("正在识别合格证，完成后自动预填…");
  expect(screen.getByRole("radio", { name: "自动筛选合格证页" })).toBeDisabled();
  expect(screen.getByRole("radio", { name: "全部页面" })).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "选择合格证原件" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  await act(() => Promise.resolve().then(() => finish({ run: completedRun(3) })));
  expect(screen.queryByRole("textbox", { name: "明细1 合格证编号" })).not.toBeInTheDocument();
  expect(vi.mocked(requestJson).mock.calls.filter(([url]) => String(url).endsWith("/recognize"))).toHaveLength(1);
  expect(saved).not.toHaveBeenCalled();
});

it.each(["reopened", "local"] as const)(
  "loads an already completed %s recognition after refresh without another recognition or save",
  async (source) => {
    const complete = completedRun(3);
    const running: ReceptionRecognitionRun = { ...complete, status: "running", result: null };
    detail = { ...detail, runs: source === "reopened" ? [running] : [] };
    if (source === "local") mockRecognition(() => Promise.resolve({ run: running }));
    render(view());
    await screen.findByText("识别明细");
    if (source === "local") fireEvent.click(screen.getByRole("button", { name: "识别" }));
    const refresh = await screen.findByRole("button", { name: "刷新状态" });
    detail = { ...detail, runs: [complete] };
    fireEvent.click(refresh);
    const load = await screen.findByRole("button", { name: "载入识别结果" });
    expect(screen.queryByRole("textbox", { name: "明细1 合格证编号" })).not.toBeInTheDocument();
    fireEvent.click(load);
    expect(await screen.findByDisplayValue("CERT-1")).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "明细1 证载数量" })).toHaveValue("3");
    expect(screen.queryByRole("button", { name: "载入识别结果" })).not.toBeInTheDocument();
    expect(vi.mocked(requestJson).mock.calls.filter(([url]) => String(url).endsWith("/recognize"))).toHaveLength(
      source === "local" ? 1 : 0,
    );
    expect(vi.mocked(requestJson).mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    expect(requestMultipart).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
  },
);

it("confirms replacing the selected original's draft and keeps another original's manual lines", async () => {
  const old = { ...completedRun(2).result!.lines[0], runId: "old-run", certificateNo: "OLD" };
  const other = { ...old, id: "other-line", attachmentId: "a2", certificateNo: "OTHER", runId: null };
  saveCurrentLines([old, other]);
  detail = { ...detail, attachments: [attachment, { ...attachment, id: "a2" }], runs: [completedRun(5)] };
  render(view());
  const original = await screen.findByDisplayValue("OLD");
  fireEvent.change(original, { target: { value: "KEEP-EDIT" } });
  const notice = screen.getByText("识别已完成，明细尚未载入").closest<HTMLElement>('[role="alert"]');
  if (!notice) throw new Error("缺少识别结果提示");
  const results = within(notice);
  fireEvent.click(results.getByRole("button", { name: "载入识别结果" }));
  await screen.findAllByText("载入并替换本原件的明细？");
  fireEvent.click(screen.getByRole("button", { name: "保留当前明细" }));
  expect(screen.getByDisplayValue("KEEP-EDIT")).toBeInTheDocument();
  expect(screen.getByDisplayValue("OTHER")).toBeInTheDocument();
  const reload = await results.findByRole("button", { name: /载入识别结果$/ });
  await waitFor(() => expect(reload).toBeEnabled());
  await waitFor(() => expect(reload).not.toHaveClass(/ant-btn-loading/));
  fireEvent.click(reload);
  await screen.findAllByText("载入并替换本原件的明细？");
  fireEvent.click(screen.getByRole("button", { name: "载入并替换" }));
  expect(await screen.findByDisplayValue("CERT-1")).toBeInTheDocument();
  expect(screen.getByDisplayValue("OTHER")).toBeInTheDocument();
  expect(screen.queryByDisplayValue("KEEP-EDIT")).not.toBeInTheDocument();
  expect(vi.mocked(requestJson).mock.calls.some(([, init]) => init?.method === "POST" || init?.method === "PUT")).toBe(
    false,
  );
});

it("retains the draft when source versions change during the result replacement confirmation", async () => {
  saveCurrentLines([{ ...completedRun(2).result!.lines[0], runId: "old-run", certificateNo: "KEEP" }]);
  detail = { ...detail, runs: [completedRun(5)] };
  render(view());
  await screen.findByDisplayValue("KEEP");
  fireEvent.click(screen.getByRole("button", { name: "载入识别结果" }));
  await screen.findAllByText("载入并替换本原件的明细？");
  detail = { ...detail, batch: { ...record, updatedAt: "new-batch" } };
  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.receptionRegistration("b1") });
  });
  fireEvent.click(screen.getByRole("button", { name: "载入并替换" }));
  await screen.findByText("来源资料或维护权限已变化，请刷新后重新核对。");
  expect(screen.getByDisplayValue("KEEP")).toBeInTheDocument();
  expect(screen.queryByDisplayValue("CERT-1")).not.toBeInTheDocument();
});

it("opens existing saved data without re-recognizing and preserves edits when source versions change", async () => {
  saveCurrentLines();
  render(view());
  await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  expect(requestMultipart).not.toHaveBeenCalled();
  expect(requestJson).not.toHaveBeenCalledWith(expect.stringContaining("/recognize"), expect.anything());
  fireEvent.change(screen.getByRole("textbox", { name: "明细1 合格证编号" }), { target: { value: "KEEP" } });
  detail = { ...detail, batch: { ...record, updatedAt: "batch-v2" } };
  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.receptionRegistration("b1") });
  });
  expect(await screen.findByText("预约、申请汇总表或登记版本已变化")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "明细1 合格证编号" })).toHaveValue("KEEP");
  expect(screen.getByRole("button", { name: "核对并保存" })).toBeDisabled();
});

it("retains edited recognition lines when refreshed recognition data changes its source", async () => {
  const run = completedRun(2);
  saveCurrentLines(run.result!.lines);
  detail = { ...detail, runs: [run] };
  render(view());
  await screen.findByRole("textbox", { name: "明细1 合格证编号" });
  fireEvent.change(screen.getByRole("textbox", { name: "明细1 合格证编号" }), { target: { value: "KEEP-EDIT" } });
  detail = {
    ...detail,
    runs: [
      {
        ...run,
        sourceBatchUpdatedAt: "older-batch",
        result: { lines: [{ ...run.result!.lines[0], certificateNo: "BACKGROUND-RESULT" }], warnings: [] },
      },
    ],
  };
  await act(async () => {
    await client.invalidateQueries({ queryKey: queryKeys.receptionRegistration("b1") });
  });
  expect(await screen.findByText("识别或登记所依据的预约版本已变化")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "明细1 合格证编号" })).toHaveValue("KEEP-EDIT");
  expect(screen.getByRole("button", { name: "核对并保存" })).toBeEnabled();
});

it("shows original evidence and saved lines as read-only and never uploads an initial file without write permission", async () => {
  saveCurrentLines();
  detail = { ...detail, canWrite: false };
  render(
    view(
      <ReceptionCertificateDrawer
        record={record}
        initialFile={new File(["%PDF"], "合格证.pdf", { type: "application/pdf" })}
        onClose={vi.fn()}
        onSaved={saved}
      />,
    ),
  );
  await screen.findByText("当前账号仅可查看合格证及已确认登记");
  expect(screen.getByRole("link", { name: "下载" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "上传" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "识别" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "核对并保存" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^删除合格证\d+$/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^删除明细\d+$/ })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "明细1 合格证编号" })).toBeDisabled();
  expect(requestMultipart).not.toHaveBeenCalled();
});

it("retains a failed original and retries the same file without reconfirming registration", async () => {
  const file = new File(["synthetic pdf"], "需重试.pdf", { type: "application/pdf" });
  vi.mocked(requestMultipart)
    .mockRejectedValueOnce(new Error("连接中断"))
    .mockResolvedValueOnce({ attachment, reused: false });
  mockRecognition(() => Promise.resolve({ run: completedRun() }));
  render(view());
  await screen.findByRole("button", { name: "上传" });
  const input = screen.getByLabelText("上传合格证文件");
  fireEvent.change(input, { target: { files: [file] } });
  const retry = await screen.findByRole("button", { name: "重试上传" });
  expect(vi.mocked(requestMultipart)).toHaveBeenCalledOnce();
  fireEvent.click(retry);
  await waitFor(() => expect(vi.mocked(requestMultipart)).toHaveBeenCalledTimes(2));
  const firstData = vi.mocked(requestMultipart).mock.calls[0][1];
  const retriedData = vi.mocked(requestMultipart).mock.calls[1][1];
  expect(firstData.get("file")).toBe(file);
  expect(retriedData.get("file")).toBe(file);
  await waitFor(() => expect(screen.queryByRole("button", { name: "重试上传" })).not.toBeInTheDocument());
  expect(saved).not.toHaveBeenCalled();
});
