import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QuantitySheetView, SettlementCandidateList } from "./billingViews";

const probes = vi.hoisted(() => ({ load: vi.fn(), render: vi.fn() }));

vi.mock("./QuantitySheetView", () => ({
  QuantitySheetView: () => <input aria-label="草稿" />,
}));
vi.mock("./components/SettlementCandidateList", () => {
  probes.load();
  return {
    SettlementCandidateList: () => {
      probes.render();
      return <div>已就绪</div>;
    },
  };
});

const user = {
  id: "admin",
  username: "admin",
  displayName: "登记人员",
  phone: "",
  role: "admin" as const,
  roomIds: [],
  active: true,
  updatedAt: "2026-10-01",
};

afterEach(cleanup);

it("loads only code when opening a menu and uses the resolved module on navigation", async () => {
  const first = SettlementCandidateList.preload();
  expect(SettlementCandidateList.preload()).toBe(first);
  await first;
  expect(probes.load).toHaveBeenCalledTimes(1);
  expect(probes.render).not.toHaveBeenCalled();
  render(
    <Suspense fallback="加载中">
      <SettlementCandidateList source="quantity_sheet" user={user} />
    </Suspense>,
  );
  expect(screen.getByText("已就绪")).toBeVisible();
});

it("preserves a mounted draft when a subsequent menu preload completes", async () => {
  const form = (name: string) => (
    <Suspense fallback="加载中">
      <QuantitySheetView mode="entry" user={{ ...user, displayName: name }} />
    </Suspense>
  );
  const view = render(form("管理员"));
  expect(screen.getByText("加载中")).toBeVisible();
  const input = await screen.findByLabelText("草稿");
  fireEvent.change(input, { target: { value: "未提交" } });
  await QuantitySheetView.preload();
  view.rerender(form("管理员甲"));
  expect(screen.getByLabelText("草稿")).toBe(input);
  expect(input).toHaveValue("未提交");
});
