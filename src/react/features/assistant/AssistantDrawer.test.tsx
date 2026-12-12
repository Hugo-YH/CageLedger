import { StyleProvider } from "@ant-design/cssinjs";
import { act, cleanup, fireEvent, render as renderDom, screen, waitFor } from "@testing-library/react";
import type { DrawerProps } from "antd";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AssistantAnswer, AssistantContext, AssistantTarget } from "../../../contracts/assistant";
import { askAssistant, loadAssistantPage } from "../../api/assistant";
import { ApiError } from "../../api/client";
import { AssistantDrawer } from "./AssistantDrawer";

vi.mock("../../api/assistant", () => ({ askAssistant: vi.fn(), loadAssistantPage: vi.fn() }));
vi.mock("./AssistantFeedback", () => ({ AssistantFeedback: () => null }));
vi.mock("../../components/ui/Drawer", () => ({
  Drawer: ({ children, extra, footer, open }: DrawerProps) =>
    open ? (
      <section role="dialog" aria-label="CageLedger 助手">
        {extra}
        {children}
        {footer}
      </section>
    ) : null,
}));
const ask = vi.mocked(askAssistant);
const loadPage = vi.mocked(loadAssistantPage);
const destination: AssistantTarget = { view: "cages", roomId: "room-a", slotId: "slot-a" };
const reply: AssistantAnswer = {
  answer: "以下是系统已登记的查询结果。",
  results: [
    {
      dataset: "feeding_fee_monthly",
      label: "饲养费",
      grain: "项目负责人 × 月份",
      columns: [
        { key: "grossAmount", label: "产生金额", type: "money" },
        { key: "supportAmount", label: "单位支持", type: "money" },
        { key: "source", label: "来源", type: "text" },
      ],
      rows: [{ grossAmount: 2.5, supportAmount: null, source: "frozen" }],
      targets: [destination],
      nextOffset: null,
    },
  ],
};

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");

beforeEach(() => {
  ask.mockReset();
  loadPage.mockReset();
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  vi.stubGlobal("IntersectionObserver", ResizeObserverMock);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
  }));
});

afterEach(() => {
  cleanup();
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

async function open() {
  fireEvent.click(screen.getByRole("button", { name: "打开 CageLedger 助手" }));
  // The first open loads Ant Design X and the Markdown renderer in the test worker.
  return await screen.findByRole("textbox", { name: "业务查询问题" }, { timeout: 3000 });
}

function render(ui: ReactElement) {
  // Keep real component markup and accessibility queries while leaving stylesheet layout to the browser suite.
  const styleContainer = document.createElement("div");
  return renderDom(ui, {
    wrapper: ({ children }) => <StyleProvider container={styleContainer}>{children}</StyleProvider>,
  });
}

it("fills a suggested question and submits only on plain Enter after Chinese composition", async () => {
  ask.mockResolvedValueOnce({ answer: "查询完成。", results: [] });
  render(<AssistantDrawer mobile canLocate={() => false} locate={vi.fn()} />);
  const input = await open();
  expect(input).toHaveAttribute("maxlength", "500");
  expect(screen.getByRole("button", { name: "查询" })).toBeDisabled();
  fireEvent.click(await screen.findByRole("button", { name: "查当前空笼位" }));
  expect(input).toHaveValue("查当前空笼位");
  expect(input).toHaveFocus();

  fireEvent.compositionStart(input);
  fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(ask).not.toHaveBeenCalled();

  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(await screen.findByText("查询完成。")).toBeVisible();
  expect(ask).toHaveBeenCalledTimes(1);
  expect(input).toHaveValue("");
});

it("clears a pending conversation without displaying late progress or a late answer", async () => {
  let finish: (answer: AssistantAnswer) => void = () => {};
  ask.mockReturnValueOnce(new Promise<AssistantAnswer>((resolve) => (finish = resolve)));
  render(<AssistantDrawer mobile canLocate={() => false} locate={vi.fn()} />);
  const input = await open();
  sendQuestion(input, "查当前空笼位");
  const [, , signal, , , progress] = ask.mock.calls[0];
  expect(input).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "清空对话" }));
  expect(signal.aborted).toBe(true);
  await act(() => {
    progress?.({ type: "progress", stage: "reading", label: "迟到进度" });
    finish({ answer: "迟到答复", results: [] });
    return Promise.resolve();
  });
  expect(screen.getByRole("heading", { name: "可以这样问" })).toBeVisible();
  expect(screen.queryByText("已停止查询。")).not.toBeInTheDocument();
  expect(screen.queryByText(/迟到|正在查询/u)).not.toBeInTheDocument();
  expect(input).toHaveValue("");
  expect(input).toBeEnabled();
  expect(input).toHaveFocus();
});

it("clears the table when paging detects a change in authorization", async () => {
  ask.mockResolvedValue({
    ...reply,
    results: [{ ...reply.results[0], page: { token: "page-token", offset: 0, previousOffset: null }, nextOffset: 1 }],
  });
  loadPage.mockRejectedValueOnce(new ApiError("查询数据范围已变化，请重新提问。", 403, {}));
  render(<AssistantDrawer mobile={false} canLocate={() => true} locate={vi.fn()} />);
  const question = await open();
  fireEvent.change(question, { target: { value: "查询饲养费" } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByText("¥2.50")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(await screen.findByText("查询数据范围已变化，请重新提问。")).toBeInTheDocument();
  expect(screen.queryByText("¥2.50")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "下一页" })).not.toBeInTheDocument();
  expect(loadPage).toHaveBeenCalledExactlyOnceWith("page-token", 1, expect.any(AbortSignal));
  expect(ask).toHaveBeenCalledTimes(1);
});

it("recovers the source question when a displayed page expires and disables its old row references", async () => {
  const question = "查站内反馈标题";
  ask.mockResolvedValueOnce({
    answer: "已列出反馈标题。",
    results: [{ ...feedbackTable, page: { token: "page-token", offset: 0, previousOffset: null }, nextOffset: 2 }],
  });
  loadPage.mockRejectedValueOnce(new ApiError("查询结果已过期。", 410, {}));
  render(<AssistantDrawer mobile canLocate={() => false} locate={vi.fn()} />);
  const input = await open();
  sendQuestion(input, question);
  expect(await screen.findByRole("button", { name: "追问本页第 1 条" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("查询结果已过期");
  expect(screen.getByText("导航问题")).toBeVisible();
  expect(screen.queryByRole("button", { name: "追问本页第 1 条" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "恢复来源查询" }));
  expect(input).toHaveValue(`${question}。`);
  expect(ask).toHaveBeenCalledTimes(1);
});

it("renders Markdown and localized slot status in a structured reply while preserving literal text", async () => {
  ask
    .mockResolvedValueOnce({
      answer: "## 登记数量\n\n已登记 **12 只**。\n\n> 截至 10 月 30 日",
      textFormat: "markdown",
      results: [
        {
          dataset: "slots",
          label: "笼位明细",
          grain: "笼位",
          columns: [{ key: "status", label: "当前笼位状态", type: "text" }],
          rows: [{ status: "empty" }, { status: "reserved" }],
          nextOffset: null,
        },
      ],
    })
    .mockResolvedValueOnce({ answer: "负责人 **李老师**", results: [] });
  render(<AssistantDrawer mobile={false} canLocate={() => false} locate={() => Promise.resolve(false)} />);
  const input = await open();
  const submit = (value: string) => {
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "查询" }));
  };
  submit("**李老师**组养了多少只？");
  expect(await screen.findByRole("heading", { name: "登记数量", level: 2 })).toBeVisible();
  expect(screen.getByText("12 只").tagName).toBe("STRONG");
  expect(screen.getByText("截至 10 月 30 日").closest("blockquote")).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "空位" })).toBeVisible();
  expect(screen.getByRole("cell", { name: "已预留" })).toBeVisible();
  expect(screen.getByText("**李老师**组养了多少只？")).toBeVisible();
  submit("负责人是谁？");
  expect(await screen.findByText("负责人 **李老师**")).toBeVisible();
});

it("shows structured results and resumes the same conversation after opening a business record", async () => {
  const locate = vi.fn(() => Promise.resolve(true));
  ask.mockResolvedValueOnce(reply).mockResolvedValueOnce({ answer: "这是追问结果。", results: [] });
  render(<AssistantDrawer mobile={false} canLocate={() => true} locate={locate} />);
  const question = await open();
  fireEvent.change(question, { target: { value: "查询饲养费" } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));

  expect(await screen.findByText("结算账单快照")).toBeInTheDocument();
  expect(screen.getByText("¥2.50")).toBeInTheDocument();
  expect(screen.getByText("未提供")).toBeInTheDocument();
  expect(ask.mock.calls[0].slice(0, 2)).toEqual(["查询饲养费", []]);
  fireEvent.click(screen.getByRole("button", { name: "定位记录" }));
  await waitFor(() => expect(locate).toHaveBeenCalledExactlyOnceWith(destination));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "业务查询问题" })).not.toBeInTheDocument());

  fireEvent.change(await open(), { target: { value: "再按月份看" } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByText("这是追问结果。")).toBeInTheDocument();
  expect(ask.mock.calls[1].slice(0, 2)).toEqual(["再按月份看", [{ role: "user", content: "查询饲养费" }]]);
});

it("cancels an active query, keeps the draft, and ignores a late result", async () => {
  let finish: (answer: AssistantAnswer) => void = () => {};
  ask
    .mockReturnValueOnce(new Promise<AssistantAnswer>((resolve) => (finish = resolve)))
    .mockRejectedValueOnce(new ApiError("错误", 403, {}));
  render(<AssistantDrawer mobile canLocate={() => false} locate={() => Promise.resolve(false)} />);
  const question = await open();
  fireEvent.change(question, { target: { value: "查当前空笼位" } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  const progress = ask.mock.calls[0][5];
  const stage = { type: "progress", stage: "reading", label: "正在读取业务记录" } as const;
  expect(screen.getByRole("heading", { name: "正在查询" })).toBeVisible();
  expect(screen.queryByText(stage.label)).not.toBeInTheDocument();
  act(() => progress?.(stage));
  expect(screen.getByRole("status")).toHaveTextContent(stage.label);
  act(() => progress?.({ ...stage, stage: "calculating", label: "正在计算汇总" }));
  expect(screen.queryByText(stage.label)).not.toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("正在计算汇总");
  fireEvent.click(screen.getByRole("button", { name: "停止查询" }));
  expect(ask.mock.calls[0][2].aborted).toBe(true);
  await act(() => {
    progress?.(stage);
    finish(reply);
    return Promise.resolve();
  });
  expect(screen.queryByText(stage.label)).not.toBeInTheDocument();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(screen.queryByText("结算账单快照")).not.toBeInTheDocument();
  expect(screen.getByText("已停止查询。")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "业务查询问题" })).toHaveValue("查当前空笼位");
  expect(question).toHaveFocus();

  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("当前账号没有查询权限");
  expect(question).toHaveValue("查当前空笼位");
});

it("starts a fee reply at the scoped headline and discloses monthly sources and missing amounts on mobile", async () => {
  const scroll = vi.fn();
  const priorScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
  const workflow: AssistantTarget = { view: "workflow-center", workflowId: "fee-sep" };
  const locate = vi.fn(() => Promise.resolve(true));
  ask.mockResolvedValueOnce({
    ...reply,
    summary: {
      kind: "feeding_fee",
      feeMetric: "payableAmount",
      person: "张三",
      period: { months: ["2026-09", "2026-10", "2026-11"], asOf: "2026-12-02", cutoff: null },
      groups: [
        {
          pi: "张三",
          amounts: {
            grossAmount: { knownSubtotal: 40, completeTotal: null, knownMonths: 2 },
            supportAmount: { knownSubtotal: 0, completeTotal: null, knownMonths: 1 },
            payableAmount: { knownSubtotal: 30, completeTotal: null, knownMonths: 2 },
          },
          coverage: {
            requestedMonths: 3,
            recordedMonths: 2,
            frozenMonths: 1,
            liveMonths: 1,
            noRecordMonths: 1,
            errorMonths: 0,
          },
          rows: [
            {
              month: "2026-09",
              status: "ready",
              source: "frozen",
              grossAmount: 10,
              supportAmount: 0,
              payableAmount: 10,
              target: workflow,
            },
            {
              month: "2026-10",
              status: "partial",
              source: "live",
              grossAmount: 30,
              supportAmount: null,
              payableAmount: 20,
              note: "未登记单位支持金额。",
            },
            {
              month: "2026-11",
              status: "no_record",
              source: null,
              grossAmount: null,
              supportAmount: null,
              payableAmount: null,
            },
          ],
        },
      ],
    },
  });
  try {
    render(<AssistantDrawer mobile canLocate={() => true} locate={locate} />);
    fireEvent.change(await open(), { target: { value: "张三过去三个月应缴多少饲养费" } });
    fireEvent.click(screen.getByRole("button", { name: "查询" }));

    expect(await screen.findByRole("heading", { name: "张三的饲养费" })).toBeVisible();
    expect(screen.getByLabelText("本次查询金额")).toHaveTextContent("应缴饲养费¥30.00已知小计");
    expect(screen.getByLabelText("本次查询金额")).toHaveAttribute("data-tone", "warning");
    expect(screen.getByText("2026 年 9 月至2026 年 11 月")).toBeVisible();
    expect(screen.getByText("¥40.00")).toBeVisible();
    expect(screen.getAllByText("已知小计 · 2 个月")).toHaveLength(2);
    expect(screen.getByText("已知小计 · 1 个月")).toBeVisible();
    expect(screen.getByText("¥0.00")).toBeVisible();
    expect(screen.getByText("完整合计待确认。")).toBeVisible();
    expect(screen.getByText(/1 个月由数量统计表暂算 · 2026 年 11 月无记录/)).toBeVisible();
    expect(screen.getByText("2026 年 10 月 未登记单位支持金额。")).toBeVisible();
    expect(screen.queryByText("结算账单快照")).not.toBeInTheDocument();
    expect(scroll).toHaveBeenLastCalledWith({ block: "start", behavior: "instant" });
    expect(scroll.mock.contexts.at(-1)).toContainElement(screen.getByRole("heading", { name: "张三的饲养费" }));

    const disclosure = screen.getByRole("button", { name: "逐月明细" });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    fireEvent.keyDown(disclosure, { key: "Enter" });
    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(screen.getByText("结算账单快照")).toBeVisible());
    expect(screen.getAllByText("¥0.00")).toHaveLength(2);
    expect(screen.getByText("部分金额缺失")).toBeVisible();
    expect(screen.getByText("无记录")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "定位记录" }));
    await waitFor(() => expect(locate).toHaveBeenCalledExactlyOnceWith(workflow));
  } finally {
    if (priorScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", priorScroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("uses clarification selection and reuses the confirmed scope for a typed follow-up", async () => {
  const context: AssistantContext = { kind: "current_animals", person: "张三" };
  const action = { iacuc: "IACUC-A" };
  const scoped = { ...context, ...action };
  const anchor = { question: "张三现在养了多少只？" };
  const clarification = { ...anchor, clarification: "请确认查询的伦理编号。" };
  ask
    .mockResolvedValueOnce({
      answer: "请确认查询的伦理编号。",
      results: [],
      context,
      dialogue: clarification,
      followUps: [{ label: "IACUC-A", action }],
    })
    .mockResolvedValueOnce({
      answer: "这是在养数量摘要。",
      results: [],
      context: scoped,
      dialogue: anchor,
      summary: {
        kind: "current_animals",
        person: "张三",
        iacuc: "IACUC-A",
        period: { asOf: "2026-12-02" },
        groups: [{ pi: "张三、李四", activeCages: 23, missingCages: 4, recordedAnimals: 128 }],
      },
    })
    .mockResolvedValueOnce({ answer: "房间结果已返回。", results: [] });
  render(<AssistantDrawer mobile canLocate={() => false} locate={() => Promise.resolve(false)} />);
  const question = await open();
  fireEvent.change(question, { target: { value: "张三现在养了多少只？" } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));

  expect(await screen.findByText("请确认查询的伦理编号。")).toBeVisible();
  fireEvent.change(question, { target: { value: "再按房间看" } });
  fireEvent.click(screen.getByRole("button", { name: "IACUC-A" }));
  expect(await screen.findByRole("heading", { name: "张三的当前在养数量" })).toBeVisible();
  expect(ask.mock.calls[1]).toEqual([
    "IACUC-A",
    [{ role: "user", content: "张三现在养了多少只？" }],
    expect.any(AbortSignal),
    context,
    action,
    expect.any(Function),
    clarification,
    { pageSize: 10 },
  ]);
  expect(screen.getByText("128 只")).toBeVisible();
  expect(screen.getByText("负责人组合 张三、李四")).toBeVisible();
  expect(screen.getByText("截至 2026-12-02 · IACUC IACUC-A")).toBeVisible();
  expect(screen.getByText("未填只数的笼位未计入已登记动物数量。")).toBeVisible();
  expect(question).toHaveValue("再按房间看");

  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByText("房间结果已返回。")).toBeVisible();
  expect(ask.mock.calls[2]).toEqual([
    "再按房间看",
    [{ role: "user", content: "张三现在养了多少只？" }],
    expect.any(AbortSignal),
    scoped,
    undefined,
    expect.any(Function),
    anchor,
    { pageSize: 10 },
  ]);
});

it("asks for a source and switches sources while retaining the selected animal scope", async () => {
  const scope: AssistantContext = { kind: "current_animals", person: "张三", species: "rabbit", cutoff: "2026-11-15" };
  const cageScope: AssistantContext = { ...scope, source: "cage_map" };
  const ledgerScope: AssistantContext = { ...scope, source: "quantity_sheets" };
  const target = { view: "billing-quantity-saved" };
  const locate = vi.fn(() => Promise.resolve(true));
  ask
    .mockResolvedValueOnce({
      answer: "请选择数据来源。",
      textFormat: "markdown",
      clarification: {
        title: "按哪个来源统计动物数量？",
        description: "**笼位图**反映当前占用。数量统计表反映指定日期的结余。",
      },
      context: scope,
      followUps: [
        { label: "按笼位图", action: { source: "cage_map" } },
        { label: "按数量统计表", action: { source: "quantity_sheets" } },
      ],
      results: [],
    })
    .mockResolvedValueOnce({
      answer: "这是笼位图的在养数量。",
      summary: {
        kind: "current_animals",
        source: "cage_map",
        person: "张三",
        species: "兔",
        period: { asOf: "2026-11-15" },
        groups: [{ pi: "张三", activeCages: 5, missingCages: 1, recordedAnimals: 11 }],
      },
      followUps: [{ label: "改按数量统计表", action: { source: "quantity_sheets" } }],
      context: cageScope,
      results: [],
    })
    .mockResolvedValueOnce({
      answer: "这是数量统计表的动物结余。",
      summary: {
        kind: "current_animals",
        source: "quantity_sheets",
        person: "张三",
        species: "兔",
        period: { asOf: "2026-11-15", month: "2026-11", recordedThrough: "2026-11-13" },
        groups: [
          { pi: "张三", recordCount: 2, missingCount: 1, recordedAnimals: 12, recordedCages: 0, missingCageCount: 1 },
        ],
        notes: ["使用已保存的数量统计表。"],
        target,
      },
      context: ledgerScope,
      results: [],
    });
  render(<AssistantDrawer mobile canLocate={() => true} locate={locate} />);
  const question = "2026-11-15 张三的兔有多少只？";
  fireEvent.change(await open(), { target: { value: question } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));

  expect(await screen.findByRole("heading", { name: "按哪个来源统计动物数量？", level: 4 })).toBeVisible();
  expect(screen.getByText("笼位图", { exact: true }).tagName).toBe("STRONG");
  expect(screen.queryByText("请选择数据来源。")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "按数量统计表" })).toHaveStyle({ minHeight: "44px" });
  fireEvent.click(screen.getByRole("button", { name: "按笼位图" }));
  expect(await screen.findByText("数据来源 笼位图")).toBeVisible();
  expect(screen.getByText("在用笼位")).toBeVisible();
  expect(ask.mock.calls[1]).toEqual([
    "按笼位图",
    [{ role: "user", content: question }],
    expect.any(AbortSignal),
    scope,
    { source: "cage_map" },
    expect.any(Function),
    undefined,
    { pageSize: 10 },
  ]);

  fireEvent.click(screen.getByRole("button", { name: "改按数量统计表" }));
  expect(await screen.findByText("数据来源 数量统计表")).toBeVisible();
  expect(screen.getByText("已登记只数小计")).toBeVisible();
  expect(screen.getByText("已登记笼数小计")).toBeVisible();
  expect(screen.getByText("12 只")).toBeVisible();
  expect(screen.getByText("共 2 张数量统计表")).toBeVisible();
  expect(screen.getByText("0 笼")).toBeVisible();
  expect(screen.getByText("1 张表的只数待核对")).toBeVisible();
  expect(screen.getByText("1 张表的笼数待核对")).toBeVisible();
  expect(screen.getByText("最近记录日期 2026-11-13")).toBeVisible();
  expect(screen.getByText("使用已保存的数量统计表。")).toBeVisible();
  expect(screen.getAllByText("在用笼位")).toHaveLength(1);
  expect(ask.mock.calls[2]).toEqual([
    "改按数量统计表",
    [{ role: "user", content: question }],
    expect.any(AbortSignal),
    cageScope,
    { source: "quantity_sheets" },
    expect.any(Function),
    undefined,
    { pageSize: 10 },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "打开数量统计表" }));
  await waitFor(() => expect(locate).toHaveBeenCalledExactlyOnceWith(target));
});

it("keeps useful separate results and uses a standalone clarification without stale scope", async () => {
  ask
    .mockResolvedValueOnce({
      answer: "没有数量统计表记录。",
      summary: {
        kind: "current_animals",
        source: "quantity_sheets",
        person: "张三",
        period: { asOf: "2026-11-15", month: "2026-11" },
        groups: [],
      },
      context: { kind: "current_animals", source: "quantity_sheets", person: "张三" },
      results: [
        { dataset: "quantity_rows", label: "数量表变动明细", grain: "记录", columns: [], rows: [], nextOffset: null },
        ...reply.results,
      ],
      followUps: [{ label: "查看待进驻任务", question: "当前有哪些待进驻任务？" }],
    })
    .mockResolvedValueOnce({
      answer: "暂时没有待进驻任务。",
      results: [
        { dataset: "placement_tasks", label: "待进驻任务明细", grain: "记录", columns: [], rows: [], nextOffset: null },
      ],
    })
    .mockResolvedValueOnce({ answer: "已查看今天计划进驻的任务。", results: [] });
  render(<AssistantDrawer mobile canLocate={() => false} locate={() => Promise.resolve(false)} />);
  const question = await open();
  fireEvent.change(question, { target: { value: "查张三的数量统计表" } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));

  expect(await screen.findByText("未查到符合范围的数量统计表记录。")).toBeVisible();
  expect(screen.queryByText("数量表变动明细")).not.toBeInTheDocument();
  expect(screen.getByText("¥2.50")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "查看待进驻任务" }));
  expect(await screen.findByText("暂时没有待进驻任务。")).toBeVisible();
  expect(screen.queryByText("待进驻任务明细")).not.toBeInTheDocument();
  expect(ask.mock.calls[1]).toEqual([
    "当前有哪些待进驻任务？",
    [],
    expect.any(AbortSignal),
    undefined,
    undefined,
    expect.any(Function),
    undefined,
    { pageSize: 10 },
  ]);

  fireEvent.change(question, { target: { value: "今天呢？" } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByText("已查看今天计划进驻的任务。")).toBeVisible();
  expect(ask.mock.calls[2]).toEqual([
    "今天呢？",
    [{ role: "user", content: "当前有哪些待进驻任务？" }],
    expect.any(AbortSignal),
    undefined,
    undefined,
    expect.any(Function),
    undefined,
    { pageSize: 10 },
  ]);
});

it("starts the history at the new topic selected by the planner", async () => {
  const first = "查询饲养费";
  const second = "我要查待进驻";
  const secondDialogue = { question: second, clarification: "要查哪个房间？" };
  ask
    .mockResolvedValueOnce({ answer: "费用查询结果", results: [], dialogue: { question: first } })
    .mockResolvedValueOnce({
      answer: secondDialogue.clarification,
      results: [],
      clarification: { title: secondDialogue.clarification },
      dialogue: secondDialogue,
    })
    .mockResolvedValueOnce({ answer: "已按所选房间查询", results: [] });
  render(<AssistantDrawer mobile canLocate={() => false} locate={() => Promise.resolve(false)} />);
  const input = await open();
  const submit = (text: string) => {
    fireEvent.change(input, { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "查询" }));
  };
  submit(first);
  await screen.findByText("费用查询结果");
  submit(second);
  await screen.findByText(secondDialogue.clarification);
  submit("8021");
  await screen.findByText("已按所选房间查询");
  expect(ask.mock.calls[2][1]).toEqual([{ role: "user", content: second }]);
  expect(ask.mock.calls[2][6]).toEqual(secondDialogue);
});

it("posts a typed choice of experiment owner and distinguishes that identity from the project PI", async () => {
  const context: AssistantContext = { kind: "current_animals", person: "张三", source: "cage_map" };
  ask
    .mockResolvedValueOnce({
      answer: "按哪个负责人角色查询？",
      clarification: { title: "按哪个负责人角色查询？" },
      results: [],
      context,
      followUps: [
        { label: "按项目负责人查询", action: { personRole: "pi" } },
        { label: "按实验负责人查询", action: { personRole: "owner" } },
      ],
    })
    .mockResolvedValueOnce({
      answer: "按实验负责人查询。",
      results: [],
      summary: {
        kind: "current_animals",
        person: "张三",
        personRole: "owner",
        source: "cage_map",
        period: { asOf: "2026-12-02" },
        groups: [
          { pi: "李四", activeCages: 7, missingCages: 1, recordedAnimals: 15 },
          { pi: "", activeCages: 1, missingCages: 1, recordedAnimals: null },
        ],
      },
      context: { ...context, personRole: "owner" },
    });
  render(<AssistantDrawer mobile canLocate={() => false} locate={() => Promise.resolve(false)} />);
  const question = "按笼位图查张三目前有几只动物";
  fireEvent.change(await open(), { target: { value: question } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));

  await screen.findByRole("heading", { name: "按哪个负责人角色查询？" });
  fireEvent.click(screen.getByRole("button", { name: "按实验负责人查询" }));
  expect(await screen.findByText("截至 2026-12-02 · 实验负责人")).toBeVisible();
  expect(screen.getByText("项目负责人组合 李四")).toBeVisible();
  expect(screen.getByText("未填写项目负责人")).toBeVisible();
  expect(ask.mock.calls[1]).toEqual([
    "按实验负责人查询",
    [{ role: "user", content: question }],
    expect.any(AbortSignal),
    context,
    { personRole: "owner" },
    expect.any(Function),
    undefined,
    { pageSize: 10 },
  ]);
});

it("describes the fees reached through an experiment owner as project charges", async () => {
  ask.mockResolvedValueOnce({
    answer: "按项目查询。",
    results: [],
    summary: {
      kind: "feeding_fee",
      person: "张三",
      personRole: "owner",
      iacuc: "IACUC-A",
      period: { months: ["2026-11"], asOf: "2026-12-02", cutoff: null },
      groups: [],
      notes: ["饲养费按项目负责人组合结算。"],
    },
  });
  render(<AssistantDrawer mobile canLocate={() => false} locate={() => Promise.resolve(false)} />);
  fireEvent.change(await open(), { target: { value: "查实验负责人张三在项目 IACUC-A 的饲养费" } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));

  expect(await screen.findByRole("heading", { name: "项目饲养费" })).toBeVisible();
  expect(screen.getByText("实验负责人 张三")).toBeVisible();
  expect(screen.getByText(/IACUC-A$/)).toBeVisible();
  expect(screen.getByText("饲养费按项目负责人组合结算。")).toBeVisible();
});

it("keeps missing counts visible, discloses evidence and anchors a follow-up to its source turn", async () => {
  const question = "8103这周会到多少动物";
  const arrivalContext = { roomId: "room-8103", weekStart: "2026-11-30" };
  ask
    .mockResolvedValueOnce({
      answer: "8103 本周预计入房，已核实 2 笼。",
      evidence: {
        basis: "按上周实际接收记录汇总",
        missing: ["接收只数待核实"],
        completeness: "partial",
        detailMode: "collapsed",
      },
      results: reply.results,
      arrivalContext,
      dialogue: { question },
      followUps: [
        { label: "按批次查看", question: "按批次查看", continuesPrevious: true },
        { label: "看待入房", question: "还有多少没到？", continuesPrevious: true },
        { label: "看实际入房", question: "实际入房多少？", continuesPrevious: true },
      ],
    })
    .mockResolvedValueOnce({
      answer: "当前空笼位已核对。",
      dialogue: { question: "目前有几个空位" },
      results: [],
    })
    .mockResolvedValueOnce({ answer: "已列出批次", results: [] });
  render(<AssistantDrawer mobile canLocate={() => true} locate={vi.fn()} />);
  const input = await open();
  const submit = (value: string) => {
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "查询" }));
  };
  submit(question);
  expect(await screen.findByText("接收只数待核实")).toBeVisible();
  expect(screen.getByRole("button", { name: "看待入房" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "看实际入房" })).not.toBeInTheDocument();
  expect(screen.queryByText("结算账单快照")).not.toBeInTheDocument();
  const evidence = screen.getByRole("button", { name: "查看依据" });
  fireEvent.keyDown(evidence, { key: "Enter" });
  await waitFor(() => expect(screen.getByText("按上周实际接收记录汇总")).toBeVisible());
  expect(screen.getByRole("list", { name: "饲养费" })).toHaveTextContent("结算账单快照");
  submit("目前有几个空位");
  expect(await screen.findByText("当前空笼位已核对。")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "按批次查看" }));
  expect(await screen.findByText("已列出批次")).toBeVisible();
  expect(ask.mock.calls[2][1]).toEqual([{ role: "user", content: question }]);
  expect(ask.mock.calls[2][7]).toMatchObject({ arrivalContext });
});

it("removes a conflicting page room only when the user selects the offered scope change", async () => {
  const room = { id: "room-8104", name: "8104" };
  ask
    .mockResolvedValueOnce({
      answer: "",
      clarification: { title: "要切换到 8103 吗？" },
      followUps: [
        { label: "切换到 8103", question: "8103 这周会到多少动物", continuesPrevious: true, clearRoom: true },
      ],
      results: [],
    })
    .mockResolvedValueOnce({ answer: "已核对 8103", results: [] });
  render(<AssistantDrawer mobile={false} canLocate={() => false} locate={vi.fn()} room={room} />);
  const input = await open();
  fireEvent.change(input, { target: { value: "8103 这周会到多少动物" } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByText("要切换到 8103 吗？")).toBeVisible();
  expect(ask.mock.calls[0][7]?.roomId).toBe("room-8104");
  fireEvent.click(screen.getByRole("button", { name: "切换到 8103" }));
  expect(await screen.findByText("已核对 8103")).toBeVisible();
  expect(ask.mock.calls[1][7]?.roomId).toBeUndefined();
  expect(screen.queryByText("当前饲养间 · 8104")).not.toBeInTheDocument();
});

it("shows the scoped list before its evidence and starts a new topic without discarding the transcript", async () => {
  const firstQuestion = "看一下十一月的服务费明细";
  const evidence = {
    basis: "已保存的技术服务费明细",
    completeness: "complete" as const,
    detailMode: "expanded" as const,
    scopeLabels: ["服务月份 2026-11"],
  };
  ask
    .mockResolvedValueOnce({
      answer: "珠江新城设施有一笔 18.50 元的服务费。",
      dialogue: { question: firstQuestion, queryToken: "prior-scope" },
      evidence,
      results: [
        {
          dataset: "technical_service_sheets",
          label: "服务费明细",
          grain: "单据",
          columns: [
            { key: "facility", label: "设施", type: "text" },
            { key: "amount", label: "金额", type: "money" },
          ],
          rows: [{ facility: "zhujiang", amount: 18.5 }],
          nextOffset: null,
          reference: "prior-row",
        },
      ],
    })
    .mockResolvedValueOnce({ answer: "已切换到巡检。", results: [] });
  render(<AssistantDrawer mobile canLocate={() => false} locate={vi.fn()} />);
  const input = await open();
  fireEvent.change(input, { target: { value: firstQuestion } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByLabelText("已应用的查询范围")).toHaveTextContent("服务月份 2026-11");
  const list = screen.getByRole("list", { name: "服务费明细" });
  expect(list).toHaveTextContent("珠江新城设施");
  expect(list).toHaveTextContent("¥18.50");
  const disclose = screen.getByRole("button", { name: "查看依据" });
  expect(disclose).toHaveAttribute("aria-expanded", "false");
  expect(list.compareDocumentPosition(disclose) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "追问本页第 1 条" }));
  expect(screen.getByText("服务费明细 · 第 1 条")).toBeVisible();
  fireEvent.change(input, { target: { value: "下次巡检在几号？" } });
  const topicButton = screen.getByRole("button", { name: "新话题" });
  fireEvent.click(topicButton);
  expect(topicButton).toHaveAttribute("aria-pressed", "true");
  expect(input).toHaveValue("下次巡检在几号？");
  expect(screen.queryByText("服务费明细 · 第 1 条")).not.toBeInTheDocument();
  fireEvent.click(topicButton);
  expect(screen.getByText("服务费明细 · 第 1 条")).toBeVisible();
  fireEvent.click(topicButton);
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByText("已切换到巡检。")).toBeVisible();
  expect(list).toBeVisible();
  expect(topicButton).toHaveAttribute("aria-pressed", "false");
  const [, history, , context, , , dialogue, focus] = ask.mock.calls[1];
  expect(history).toEqual([]);
  expect([context, dialogue, focus]).toEqual([undefined, undefined, { pageSize: 10 }]);
});

const feedbackTable = {
  dataset: "feedback",
  label: "站内反馈",
  grain: "反馈",
  columns: [{ key: "title", label: "反馈标题", type: "text" }],
  rows: [{ title: "导航问题" }, { title: "结算建议" }],
  nextOffset: null,
  reference: "feedback-result",
};

function sendQuestion(input: HTMLElement, question: string) {
  fireEvent.change(input, { target: { value: question } });
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
}

it("limits automatic record references to deictic questions and follows explicit topic transitions across four turns", async () => {
  const feedback = "列一下站内反馈标题";
  const aboutRow = "第二条是谁提交的？";
  const accounts = "换个问题，查停用账号";
  const accountFollowUp = "按更新时间排序";
  ask
    .mockResolvedValueOnce({
      answer: "站内反馈共有两条。",
      results: [feedbackTable],
      dialogue: { question: "查站内反馈的标题", transition: "new" },
      evidence: {
        basis: "反馈记录",
        completeness: "partial",
        dataCompleteness: "complete",
        coverage: "paged",
        reviewStatus: "unavailable",
        scopeLabels: ["站内反馈"],
        missing: ["模型口径复核未完成，以下为站内查询结果。"],
      },
    })
    .mockResolvedValueOnce({
      answer: "已核对第二条反馈的提交者。",
      results: [feedbackTable],
      dialogue: { question: "查站内反馈的标题", transition: "refine" },
    })
    .mockResolvedValueOnce({
      answer: "已查询停用账号。",
      results: [],
      dialogue: { question: "查停用账号", transition: "new" },
    })
    .mockResolvedValueOnce({ answer: "已按更新时间排序。", results: [] });
  render(<AssistantDrawer mobile={false} canLocate={() => false} locate={vi.fn()} />);
  const input = await open();
  sendQuestion(input, feedback);
  expect(await screen.findByText("站内反馈共有两条。")).toBeVisible();
  expect(screen.getByLabelText("查询结果说明")).toHaveTextContent("明细分批显示 · 查询口径复核暂未完成");
  expect(screen.queryByText("部分数据待核实")).not.toBeInTheDocument();
  expect(screen.queryByText("模型口径复核未完成，以下为站内查询结果。")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "移除结果引用" })).not.toBeInTheDocument();

  fireEvent.change(input, { target: { value: aboutRow } });
  expect(screen.getByText("站内反馈 · 第 1–2 条")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByText("已核对第二条反馈的提交者。")).toBeVisible();
  expect(ask.mock.calls[1][7]?.record).toMatchObject({ token: feedbackTable.reference });

  sendQuestion(input, accounts);
  expect(await screen.findByText("已查询停用账号。")).toBeVisible();
  expect(ask.mock.calls[2][7]?.record).toBeUndefined();
  sendQuestion(input, accountFollowUp);
  expect(await screen.findByText("已按更新时间排序。")).toBeVisible();
  expect(ask.mock.calls[3][1]).toEqual([{ role: "user", content: accounts }]);
  expect(ask.mock.calls[3][6]).toEqual({ question: "查停用账号", transition: "new" });
});

it("retries a failed clarification choice with its ID, original scope and topic after an intervening query", async () => {
  const question = "查上月反馈";
  const room = { id: "room-a", name: "A 区" };
  const options = [{ id: "module-billing", label: "结算管理" }];
  const dialogue = { question, transition: "new" as const, pending: { field: "module", options } };
  const requestId = "d543529c44788eb1";
  ask
    .mockResolvedValueOnce({
      answer: "",
      results: [],
      clarification: { title: "按哪个模块查反馈？", field: "module", options },
      dialogue,
    })
    .mockRejectedValueOnce(new ApiError("助手繁忙，请稍后重试。", 503, { requestId }))
    .mockResolvedValueOnce({
      answer: "已查询停用账号。",
      results: [],
      dialogue: { question: "查停用账号", transition: "new" },
    })
    .mockResolvedValueOnce({
      answer: "已查到结算反馈。",
      results: [],
      dialogue: { ...dialogue, transition: "clarify" },
    });

  render(<AssistantDrawer mobile={false} canLocate={() => false} locate={vi.fn()} room={room} />);
  const input = await open();
  sendQuestion(input, question);
  fireEvent.click(await screen.findByRole("button", { name: "结算管理" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(requestId);
  expect(screen.getByRole("alert")).toHaveTextContent("助手繁忙");
  expect(screen.getByText("结算管理", { selector: ".assistant-question" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "移除当前饲养间" }));

  sendQuestion(input, "查停用账号");
  expect(await screen.findByText("已查询停用账号。")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "重试这轮查询" }));
  expect(await screen.findByText("已查到结算反馈。")).toBeVisible();
  const selected = ask.mock.calls[1];
  const retried = ask.mock.calls[3];
  expect(retried.slice(0, 2)).toEqual(selected.slice(0, 2));
  expect(retried.slice(6)).toEqual(selected.slice(6));
  expect(retried[6]).toEqual(dialogue);
  expect(retried[7]).toMatchObject({ roomId: room.id, clarificationChoice: "module-billing" });
  expect(retried[2]).not.toBe(selected[2]);
});

it("prepares the source of an expired record and leaves row selection for the refreshed results", async () => {
  const root = "查站内反馈";
  ask
    .mockResolvedValueOnce({
      answer: "已列出反馈。",
      results: [feedbackTable],
      dialogue: { question: root, queryToken: "previous-topic", transition: "new" },
    })
    .mockRejectedValueOnce(new ApiError("这组查询结果已过期，请重新提问。", 410, {}))
    .mockResolvedValueOnce({ answer: "已重新查询反馈。", results: [] });
  render(<AssistantDrawer mobile={false} canLocate={() => false} locate={vi.fn()} />);
  const input = await open();
  sendQuestion(input, root);
  expect(await screen.findByText("已列出反馈。")).toBeVisible();
  sendQuestion(input, "第一条是谁提交的？");
  expect(await screen.findByRole("alert")).toHaveTextContent("查询结果已过期");
  expect(screen.queryByRole("button", { name: "重试这轮查询" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "恢复来源查询" }));
  expect(input).toHaveValue(`${root}。`);
  expect(screen.getByRole("status")).toHaveTextContent("继续查看明细或选择记录");
  expect(ask).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByText("已重新查询反馈。")).toBeVisible();
  expect(ask.mock.calls[2].slice(0, 2)).toEqual([`${root}。`, []]);
  expect(ask.mock.calls[2].slice(6)).toEqual([undefined]);
  expect(input).toHaveValue("");
});

it("continues an older pinned record in its own room and retains the branch for the next question", async () => {
  const original = "查来源房间的反馈";
  const other = "查当前房间的反馈";
  const firstFollowUp = "这条是谁提交的？";
  const origin = { id: "room-origin", name: "来源房间" };
  const pageRoom = { id: "room-current", name: "当前房间" };
  const originalDialogue = { question: original, transition: "new" as const, queryToken: "original-scope" };
  const followDialogue = { question: original, transition: "refine" as const };
  ask
    .mockResolvedValueOnce({ answer: "已查到旧反馈。", results: [feedbackTable], dialogue: originalDialogue })
    .mockResolvedValueOnce({ answer: "已查到新房间。", results: [], dialogue: { question: other, transition: "new" } })
    .mockResolvedValueOnce({ answer: "已核实提交者。", results: [], dialogue: followDialogue })
    .mockResolvedValueOnce({ answer: "已核实状态。", results: [], dialogue: followDialogue })
    .mockResolvedValueOnce({
      answer: "已开始新话题。",
      results: [],
      dialogue: { question: "查其他内容", transition: "new" },
    });
  const props = { mobile: true, canLocate: () => false, locate: vi.fn() };
  const { rerender } = render(<AssistantDrawer {...props} room={origin} />);
  const input = await open();
  sendQuestion(input, original);
  expect(await screen.findByText("已查到旧反馈。")).toBeVisible();
  rerender(<AssistantDrawer {...props} room={pageRoom} />);
  sendQuestion(input, other);
  expect(await screen.findByText("已查到新房间。")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "追问本页第 1 条" }));
  expect(screen.getByText("查询饲养间 · 来源房间")).toBeVisible();
  sendQuestion(input, firstFollowUp);
  expect(await screen.findByText("已核实提交者。")).toBeVisible();
  expect(ask.mock.calls[2][1]).toEqual([{ role: "user", content: original }]);
  expect(ask.mock.calls[2][6]).toEqual(originalDialogue);
  expect(ask.mock.calls[2][7]).toMatchObject({ roomId: origin.id, record: { token: feedbackTable.reference, row: 1 } });

  sendQuestion(input, "状态呢？");
  expect(await screen.findByText("已核实状态。")).toBeVisible();
  expect(ask.mock.calls[3][1].map((message) => message.content)).toEqual([original, firstFollowUp]);
  expect(ask.mock.calls[3][6]).toEqual(followDialogue);
  expect(ask.mock.calls[3][7]).toMatchObject({ roomId: origin.id, record: { token: feedbackTable.reference, row: 1 } });

  sendQuestion(input, "换个问题请查其他内容");
  expect(await screen.findByText("已开始新话题。")).toBeVisible();
  expect(ask.mock.calls[4][1]).toEqual([]);
  expect(ask.mock.calls[4][6]).toBeUndefined();
  expect(ask.mock.calls[4][7]).toMatchObject({ roomId: pageRoom.id });
  expect(ask.mock.calls[4][7]?.record).toBeUndefined();
});

it("rebuilds an expired refined scope as a draft without reusing its token or sending a hidden request", async () => {
  const root = "列出上月反馈";
  const refinement = "只看待处理的";
  const followUp = "这些有几条？";
  const lastScope = { question: root, transition: "refine" as const, queryToken: "refined-token" };
  ask
    .mockResolvedValueOnce({ answer: "已查上月反馈。", results: [], dialogue: { question: root, transition: "new" } })
    .mockResolvedValueOnce({ answer: "已筛选待处理反馈。", results: [], dialogue: lastScope })
    .mockRejectedValueOnce(new ApiError("这组查询结果已过期，请重新提问。", 410, {}))
    .mockResolvedValueOnce({ answer: "已重新核对待处理反馈。", results: [] });
  render(<AssistantDrawer mobile={false} canLocate={() => false} locate={vi.fn()} />);
  const input = await open();
  sendQuestion(input, root);
  expect(await screen.findByText("已查上月反馈。")).toBeVisible();
  sendQuestion(input, refinement);
  expect(await screen.findByText("已筛选待处理反馈。")).toBeVisible();
  sendQuestion(input, followUp);
  expect(await screen.findByRole("alert")).toHaveTextContent("查询结果已过期");
  expect(ask.mock.calls[2][6]).toEqual(lastScope);
  fireEvent.click(screen.getByRole("button", { name: /^恢复查询$/ }));
  const draft = `${root}。\n${refinement}。\n${followUp}`;
  expect(input).toHaveValue(draft);
  expect(input).toHaveFocus();
  expect(ask).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole("button", { name: "查询" }));
  expect(await screen.findByText("已重新核对待处理反馈。")).toBeVisible();
  expect(ask.mock.calls[3].slice(0, 2)).toEqual([draft, []]);
  expect(ask.mock.calls[3].slice(6)).toEqual([undefined]);
});

it("can resume an older answer without selecting a result row", async () => {
  const original = "按模块统计反馈";
  const originalDialogue = { question: original, transition: "new" as const, queryToken: "old-aggregate" };
  ask
    .mockResolvedValueOnce({ answer: "已按模块统计。", results: [], dialogue: originalDialogue })
    .mockResolvedValueOnce({
      answer: "已列出账号。",
      results: [],
      dialogue: { question: "列出账号", transition: "new" },
    })
    .mockResolvedValueOnce({
      answer: "已核实上月情况。",
      results: [],
      dialogue: { ...originalDialogue, transition: "refine" },
    });
  render(<AssistantDrawer mobile={false} canLocate={() => false} locate={vi.fn()} />);
  const input = await open();
  sendQuestion(input, original);
  expect(await screen.findByText("已按模块统计。")).toBeVisible();
  sendQuestion(input, "列出账号");
  expect(await screen.findByText("已列出账号。")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: `继续追问：${original}` }));
  expect(screen.getByText(`继续追问 · ${original}`)).toBeVisible();
  expect(input).toHaveFocus();
  sendQuestion(input, "上个月呢？");
  expect(await screen.findByText("已核实上月情况。")).toBeVisible();
  expect(ask.mock.calls[2][1].map((message) => message.content)).toEqual([original]);
  expect(ask.mock.calls[2][6]).toEqual(originalDialogue);
  expect(ask.mock.calls[2][7]).toBeUndefined();
});
