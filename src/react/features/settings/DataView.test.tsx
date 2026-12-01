import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { SessionUser } from "../../api/contracts";
import { UiProvider } from "../../state/ui";
import { DataView, HistoricalLedgerImportView } from "./DataView";

const index = vi.hoisted(() => ({ failed: false, refetch: vi.fn(), read: vi.fn() }));
vi.mock("../../api/administration", () => ({
  useIacucStatus: () => {
    index.read();
    return {
      data: index.failed ? undefined : { count: 7 },
      isPending: false,
      isError: index.failed,
      refetch: index.refetch,
    };
  },
  uploadFile: vi.fn(),
}));
vi.mock("../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => ({ success: vi.fn() }) }));

const user = { id: "admin", role: "admin" } as SessionUser;

function renderView(children: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <UiProvider>{children}</UiProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  index.failed = false;
  index.refetch.mockReset();
  index.read.mockReset();
});

it("keeps the IACUC status and retry on the project import page", () => {
  index.failed = true;
  renderView(<DataView user={user} />);
  expect(screen.getByRole("heading", { name: "IACUC 项目信息" })).toBeInTheDocument();
  expect(screen.getByText("索引状态加载失败")).toBeInTheDocument();
  expect(screen.getByText("上传 IACUC CSV")).toBeInTheDocument();
  expect(screen.queryByText("导入月汇总 Excel")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(index.refetch).toHaveBeenCalledOnce();
});

it("offers the two historical workbook imports without requesting the IACUC index", () => {
  renderView(<HistoricalLedgerImportView />);
  expect(screen.getByRole("heading", { name: "历史台账导入" })).toBeInTheDocument();
  expect(screen.getByText("导入月汇总 Excel")).toBeInTheDocument();
  expect(screen.getByText("导入欠缴汇算 Excel")).toBeInTheDocument();
  expect(screen.queryByText("上传 IACUC CSV")).not.toBeInTheDocument();
  expect(index.read).not.toHaveBeenCalled();
});
