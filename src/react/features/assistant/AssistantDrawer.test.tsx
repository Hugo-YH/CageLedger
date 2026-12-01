import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DrawerProps } from "antd";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AssistantAnswer, AssistantTarget } from "../../../contracts/assistant";
import { askAssistant } from "../../api/assistant";
import { ApiError } from "../../api/client";
import { AssistantDrawer } from "./AssistantDrawer";

vi.mock("../../api/assistant", () => ({ askAssistant: vi.fn() }));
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
