import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { use, useEffect, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SessionUser } from "../../api/contracts";
import { DEFAULT_SYSTEM_FEATURE_FLAGS } from "../../../contracts/systemFeatures";
import { UiProvider, useUiDispatch, type WorkspaceView } from "../../state/ui";
import { persistWorkspaceView } from "../../state/uiStorage";
import { useWorkspaceMemory } from "../../state/workspaceMemory";
import { useSettlementSelection } from "../billing/hooks/useSettlementSelection";
import { ReactWorkspace } from "./ReactWorkspace";

const metrics = vi.hoisted(() => ({ renders: 0, mounts: 0, pendingDashboard: null as Promise<void> | null }));
const assistantSettings = vi.hoisted(() => ({ data: undefined as { canUse: boolean } | undefined, isError: false }));
vi.mock("../../api/assistantSettings", () => ({ useAssistantAccess: () => assistantSettings }));
vi.mock("../../api/administration", () => ({ useSystemInfo: () => ({ data: { build: 275 } }) }));
vi.mock("../../api/systemFeatures", () => ({
  useSystemFeatures: () => ({ data: { enabled: DEFAULT_SYSTEM_FEATURE_FLAGS } }),
}));
vi.mock("../../api/session", () => ({ useLogout: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock("../../hooks/useIsMobileLayout", () => ({ useIsMobileLayout: () => false }));
vi.mock("./ReleaseAnnouncementGate", () => ({ ReleaseAnnouncementGate: () => null }));
vi.mock("../dashboard/DashboardView", () => ({
  DashboardView: function Dashboard({ navigate }: { navigate: (view: WorkspaceView) => void }) {
    metrics.renders += 1;
    const [draft, setDraft] = useState("");
    const [remembered, setRemembered] = useWorkspaceMemory("dashboard:test-context", "");
    useEffect(() => {
      metrics.mounts += 1;
    }, []);
    if (metrics.pendingDashboard) use(metrics.pendingDashboard);
    return (
      <section aria-label="测试业务页面">
        <input aria-label="当前草稿" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <input aria-label="页面记忆" value={remembered} onChange={(event) => setRemembered(event.target.value)} />
        <button onClick={() => navigate("technical-service-saved")}>打开技术服务</button>
      </section>
    );
  },
}));
vi.mock("../billing/BillingView", () => ({
  BillingView: function Settlement() {
    const { selectedCandidates, toggle } = useSettlementSelection();
    const item = { id: "one", month: "2026-08", pi: "甲", iacucs: [], manager: "", totalAmount: 10 };
    return (
      <input
        type="checkbox"
        aria-label="选择结算项"
        checked={selectedCandidates.length > 0}
        onChange={(event) => toggle(item, event.target.checked)}
      />
    );
  },
}));
vi.mock("../technical-services/TechnicalServiceView", () => ({
  TechnicalServiceView: ({ navigate, canExport }: { navigate: (view: WorkspaceView) => void; canExport: boolean }) => (
    <section aria-label="技术服务页面">
      <span>{canExport ? "允许导出" : "禁止导出"}</span>
      <button onClick={() => navigate("dashboard")}>返回业务首页</button>
    </section>
  ),
}));

const user: SessionUser = {
  id: "admin",
  username: "admin",
  displayName: "管理员",
  phone: "",
  role: "admin",
  roomIds: [],
  active: true,
  updatedAt: "v1",
};

beforeEach(() => {
  localStorage.clear();
  assistantSettings.data = { canUse: true };
  assistantSettings.isError = false;
  metrics.renders = 0;
  metrics.mounts = 0;
  metrics.pendingDashboard = null;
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
  localStorage.clear();
});

function workspace(account = user) {
  return (
    <UiProvider>
      <ReactWorkspace user={account} />
    </UiProvider>
  );
}

it("keeps sidebar changes outside the active business tree and preserves its draft and focus", async () => {
  render(workspace());
  const input = await screen.findByRole("textbox", { name: "当前草稿" });
  fireEvent.change(input, { target: { value: "未保存的草稿" } });
  input.focus();
  const renders = metrics.renders;
  const mounts = metrics.mounts;
  fireEvent.click(screen.getByRole("button", { name: "隐藏导航栏" }));
  expect(screen.getByRole("button", { name: "展开导航栏" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "当前草稿" })).toBe(input);
  expect(input).toHaveValue("未保存的草稿");
  expect(input).toHaveFocus();
  expect(metrics.renders).toBe(renders);
  expect(metrics.mounts).toBe(mounts);
  fireEvent.click(screen.getByRole("button", { name: "展开导航栏" }));
  expect(metrics.renders).toBe(renders);
});

it("still navigates through the current callback and restores account-scoped list context", async () => {
  const view = render(workspace());
  fireEvent.change(await screen.findByRole("textbox", { name: "页面记忆" }), { target: { value: "已选筛选" } });
  fireEvent.click(screen.getByRole("button", { name: "打开技术服务" }));
  await screen.findByRole("region", { name: "技术服务页面" });
  expect(screen.getByText("允许导出")).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem("cageledger.ui.v2") || "{}").activeView).toBe("technical-service-saved");
  fireEvent.click(screen.getByRole("button", { name: "返回业务首页" }));
  expect(await screen.findByRole("textbox", { name: "页面记忆" })).toHaveValue("已选筛选");
  view.rerender(workspace({ ...user, id: "next-account" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "页面记忆" })).toHaveValue(""));
});

it("discards settlement selections even when returning before the dashboard finishes loading", async () => {
  function Navigation() {
    const dispatch = useUiDispatch();
    return (
      <>
        <button onClick={() => dispatch({ type: "navigate", view: "dashboard" })}>加载总览</button>
        <button onClick={() => dispatch({ type: "navigate", view: "billing-settlement" })}>返回结算</button>
      </>
    );
  }
  persistWorkspaceView("billing-settlement");
  metrics.pendingDashboard = new Promise<void>(() => undefined);
  render(
    <UiProvider>
      <Navigation />
      <ReactWorkspace user={user} />
    </UiProvider>,
  );
  const selected = await screen.findByLabelText("选择结算项");
  fireEvent.click(selected);
  expect(selected).toBeChecked();
  await act(async () => {
    fireEvent.click(await screen.findByText("加载总览"));
  });
  await screen.findByRole("status", { name: "业务工作区正在加载" });
  fireEvent.click(screen.getByText("返回结算"));
  expect(await screen.findByRole("checkbox", { name: "选择结算项" })).not.toBeChecked();
});

it("updates business permissions when the current account changes", async () => {
  const view = render(workspace());
  expect(await screen.findByRole("button", { name: "打开 CageLedger 助手" })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "打开技术服务" }));
  await screen.findByText("允许导出");
  view.rerender(workspace({ ...user, role: "room_admin", billingLockAllowed: false }));
  expect(await screen.findByText("禁止导出")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "打开 CageLedger 助手" })).toBeInTheDocument();
});

it("keeps the assistant launcher hidden until the server allows it and closes it on a read error", async () => {
  assistantSettings.data = undefined;
  const view = render(workspace());
  await screen.findByRole("textbox", { name: "当前草稿" });
  expect(screen.queryByRole("button", { name: "打开 CageLedger 助手" })).not.toBeInTheDocument();

  assistantSettings.data = { canUse: true };
  view.rerender(workspace());
  expect(await screen.findByRole("button", { name: "打开 CageLedger 助手" })).toBeInTheDocument();

  assistantSettings.isError = true;
  view.rerender(workspace());
  expect(screen.queryByRole("button", { name: "打开 CageLedger 助手" })).not.toBeInTheDocument();
});

it.each(["principal-identities", "assistant-settings", "historical-ledger-import"] as const)(
  "clears a restored administrator-only settings view for a room administrator (%s)",
  async (view) => {
    persistWorkspaceView(view);
    render(workspace({ ...user, role: "room_admin" }));
    await screen.findByRole("textbox", { name: "当前草稿" });
    expect(JSON.parse(localStorage.getItem("cageledger.ui.v2") || "{}").activeView).toBe("dashboard");
  },
);
