import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { DialogActivityContext } from "../../../state/dialogActivity";
import { SettlementNoticeModal } from "./SettlementNoticeModal";

const copy = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("../../../utils/clipboard", () => ({ copyTextToClipboard: copy }));
vi.mock("../../../components/ui/Modal", () => ({
  Modal: ({ title, children }: { title?: ReactNode; children?: ReactNode }) => (
    <section>
      {title}
      {children}
    </section>
  ),
}));
afterEach(() => {
  cleanup();
  copy.mockReset();
});

const email = { subject: "结算通知", body: "待确认的结算邮件" };
const verified = { subject: "结算通知", body: "服务端保存的结算邮件" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("copies the saved notice only after the settlement is confirmed", async () => {
  const write = deferred<typeof verified>();
  copy.mockResolvedValue(true);
  const onConfirm = vi.fn(() => write.promise);
  const onCopied = vi.fn();
  render(
    <SettlementNoticeModal
      confirmed={false}
      email={email}
      pending={false}
      onCancel={vi.fn()}
      onCopied={onCopied}
      onConfirm={onConfirm}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "确认并复制" }));
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(copy).not.toHaveBeenCalled();
  await act(async () => {
    write.resolve(verified);
    await write.promise;
  });
  expect(copy).toHaveBeenCalledWith(`${verified.subject}\n\n${verified.body}`);
  expect(onCopied).toHaveBeenCalledOnce();
});

it("ignores a late confirmation result after the retained notice starts exiting", async () => {
  const write = deferred<typeof verified>();
  const onConfirm = vi.fn(() => write.promise);
  const view = (active: boolean) => (
    <DialogActivityContext.Provider value={active}>
      <SettlementNoticeModal
        confirmed={false}
        email={email}
        pending={false}
        onCancel={vi.fn()}
        onCopied={vi.fn()}
        onConfirm={onConfirm}
      />
    </DialogActivityContext.Provider>
  );
  const { rerender } = render(view(true));
  fireEvent.click(screen.getByRole("button", { name: "确认并复制" }));
  rerender(view(false));
  // The component remains mounted while Ant plays the exit animation.
  expect(screen.getByText(email.body)).toBeInTheDocument();
  await act(async () => {
    write.resolve(verified);
    await write.promise;
  });
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(copy).not.toHaveBeenCalled();
});

it("allows copying a confirmed notice without starting settlement again if the clipboard fails", async () => {
  copy.mockResolvedValue(false);
  const onConfirm = vi.fn();
  const onCopied = vi.fn();
  render(
    <SettlementNoticeModal
      confirmed
      email={verified}
      pending={false}
      onCancel={vi.fn()}
      onCopied={onCopied}
      onConfirm={onConfirm}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "复制邮件" }));
    await Promise.resolve();
  });
  expect(onConfirm).not.toHaveBeenCalled();
  expect(onCopied).not.toHaveBeenCalled();
  expect(operationFeedback.message.error).toHaveBeenCalled();
});

it("leaves the clipboard untouched when the settlement is rejected", async () => {
  const onConfirm = vi.fn().mockResolvedValue(null);
  render(
    <SettlementNoticeModal
      confirmed={false}
      email={email}
      pending={false}
      onCancel={vi.fn()}
      onCopied={vi.fn()}
      onConfirm={onConfirm}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "确认并复制" }));
    await Promise.resolve();
  });
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(copy).not.toHaveBeenCalled();
});

const operationFeedback = vi.hoisted(() => ({
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => operationFeedback }));
