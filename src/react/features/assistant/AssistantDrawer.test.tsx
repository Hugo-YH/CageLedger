import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DrawerProps } from "antd";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AssistantAnswer, AssistantContext, AssistantTarget } from "../../../contracts/assistant";
import { askAssistant } from "../../api/assistant";
import { ApiError } from "../../api/client";
import { AssistantDrawer } from "./AssistantDrawer";

vi.mock("../../api/assistant", () => ({ askAssistant: vi.fn() }));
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

beforeEach(() => {
  ask.mockReset();
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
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
  vi.unstubAllGlobals();
});

async function open() {
  fireEvent.click(screen.getByRole("button", { name: "打开 CageLedger 助手" }));
  return await screen.findByRole("textbox", { name: "业务查询问题" });
}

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
  fireEvent.click(screen.getByRole("button", { name: "停止查询" }));
  expect(ask.mock.calls[0][2].aborted).toBe(true);
  await act(() => {
    finish(reply);
    return Promise.resolve();
  });
  expect(screen.queryByText("结算账单快照")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "业务查询问题" })).toHaveValue("查当前空笼位");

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
    fireEvent.change(await open(), { target: { value: "查询张三过去三个月的饲养费" } });
    fireEvent.click(screen.getByRole("button", { name: "查询" }));

    expect(await screen.findByRole("heading", { name: "张三的饲养费" })).toBeVisible();
    expect(screen.getByText("2026 年 9 月至2026 年 11 月")).toBeVisible();
    expect(screen.getByText("¥40.00")).toBeVisible();
    expect(screen.getAllByText("已知小计 · 2 个月")).toHaveLength(2);
    expect(screen.getByText("已知小计 · 1 个月")).toBeVisible();
    expect(screen.getByText("¥0.00")).toBeVisible();
    expect(screen.getByText("完整合计待确认。")).toBeVisible();
    expect(screen.getByText(/1 个月由数量统计表暂算 · 2026 年 11 月无记录/)).toBeVisible();
    expect(screen.getByText("2026 年 10 月 未登记单位支持金额。")).toBeVisible();
    expect(screen.queryByText("结算账单快照")).not.toBeInTheDocument();
    expect(scroll).toHaveBeenLastCalledWith({ block: "start" });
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
  ask
    .mockResolvedValueOnce({
      answer: "请确认查询的伦理编号。",
      results: [],
      context,
      followUps: [{ label: "IACUC-A", action }],
    })
    .mockResolvedValueOnce({
      answer: "这是在养数量摘要。",
      results: [],
      context: scoped,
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
  ]);
});
