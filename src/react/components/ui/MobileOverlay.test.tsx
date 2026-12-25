import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { reduceMotion, restoreMotion } from "antd-mobile";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Drawer } from "./Drawer";
import { Modal } from "./Modal";
import { observeViewportResize, useMobileViewport } from "./mobileViewport";
import { useResponsiveConfirm } from "./useResponsiveConfirm";

function viewport(mobile: boolean) {
  vi.stubGlobal("matchMedia", () => ({ matches: mobile, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
}

describe("mobile overlay ownership", () => {
  beforeEach(() => {
    viewport(true);
    reduceMotion();
    // Dispatch synchronously so a pop from this test never fires inside a later test.
    history.replaceState({ view: "batches" }, "");
    vi.spyOn(history, "back").mockImplementation(() => {
      const state = { view: "batches" };
      history.replaceState(state, "");
      window.dispatchEvent(new PopStateEvent("popstate", { state }));
    });
  });

  afterEach(async () => {
    cleanup();
    await Promise.resolve();
    restoreMotion();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shares one viewport listener, reveals obscured input and releases its metrics on desktop", async () => {
    const visual = Object.assign(new EventTarget(), { scale: 1, height: 780, offsetTop: 0 });
    vi.stubGlobal("visualViewport", visual);
    vi.stubGlobal("innerHeight", 800);
    const listen = vi.spyOn(visual, "addEventListener");
    const unlisten = vi.spyOn(visual, "removeEventListener");
    const resize = vi.fn();
    const stop = observeViewportResize(resize);
    const shell = renderHook((mobile: boolean) => useMobileViewport(mobile), { initialProps: true });
    const nested = renderHook(() => useMobileViewport(true));
    expect(listen.mock.calls.map(([type]) => type)).toEqual(["resize", "scroll"]);
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--cl-visual-height")).toBe("780px");
    render(<input aria-label="输入金额" />);
    const input = screen.getByRole("textbox", { name: "输入金额" });
    const reveal = vi.fn();
    input.scrollIntoView = reveal;
    vi.spyOn(input, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 600, 100, 44));
    input.focus();
    visual.height = 450;
    visual.offsetTop = 20;
    visual.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(style.getPropertyValue("--cl-visual-height")).toBe("450px"));
    expect(style.getPropertyValue("--cl-visual-offset")).toBe("330px");
    expect(reveal).toHaveBeenCalledOnce();
    expect(resize).toHaveBeenCalledOnce();
    nested.unmount();
    expect(unlisten).not.toHaveBeenCalled();
    shell.rerender(false);
    expect(style.getPropertyValue("--cl-visual-height")).toBe("");
    expect(style.getPropertyValue("--cl-visual-offset")).toBe("");
    stop();
    expect(unlisten.mock.calls.map(([type]) => type)).toEqual(["scroll", "resize"]);
  });

  it("keeps the same draft after rotation and uses the current close policy on back", async () => {
    const close = vi.fn();
    const editor = (busy: boolean) => (
      <Drawer open title="编辑原件" onClose={close} keyboard={!busy} closable={{ disabled: busy }}>
        <input aria-label="说明" />
      </Drawer>
    );
    const { rerender, unmount } = render(editor(true));
    const dialog = await screen.findByRole("dialog", { name: "编辑原件" });
    expect(dialog.closest(".adm-popup")).toBeInTheDocument();
    const draft = screen.getByRole("textbox", { name: "说明" });
    fireEvent.change(draft, { target: { value: "批次 A" } });
    expect(screen.getByRole("button", { name: "关闭" })).toBeDisabled();
    history.back();
    fireEvent.keyDown(draft, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    expect(history.state).toEqual({ view: "batches", cageledgerMobileOverlay: true });

    viewport(false);
    rerender(editor(false));
    expect(screen.getByRole("textbox", { name: "说明" })).toBe(draft);
    expect(draft).toHaveValue("批次 A");
    history.back();
    expect(close).toHaveBeenCalledOnce();
    unmount();
    await Promise.resolve();
    expect(history.state).toEqual({ view: "batches" });
  });

  it("isolates the top layer and disables every dismissal and resubmission route while saving", async () => {
    const save = vi.fn();
    const cancel = vi.fn();
    const leave = vi.fn();
    const editor = (saving: boolean, confirm: boolean) => (
      <Drawer open title="账单" onClose={leave}>
        {confirm && (
          <Modal open title="核对账单" onOk={save} onCancel={cancel} confirmLoading={saving} okText="确认结算">
            请核对金额
          </Modal>
        )}
      </Drawer>
    );
    const { rerender } = render(editor(false, false));
    await screen.findByRole("dialog", { name: "账单" });
    rerender(editor(false, true));
    const dialog = await screen.findByRole("dialog", { name: "核对账单" });
    expect(dialog.closest(".adm-dialog")).toBeInTheDocument();
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const submit = screen.getByRole("button", { name: "确认结算" });
    fireEvent.click(submit);
    rerender(editor(true, true));
    expect(submit).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    fireEvent.click(submit);
    expect(save).toHaveBeenCalledOnce();
    history.back();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(cancel).not.toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalled();
    rerender(editor(false, true));
    history.back();
    expect(cancel).toHaveBeenCalledOnce();
    expect(leave).not.toHaveBeenCalled();
    rerender(editor(false, false));
    history.back();
    expect(leave).toHaveBeenCalledOnce();
  });

  it("uses the shell heading and accessible name without a second mobile header", async () => {
    render(
      <Modal
        open
        aria-label="核查留档详情"
        title={<span className="app-visually-hidden">核查留档详情</span>}
        closable={false}
        footer={null}
        rootClassName="app-modal-root data-quality-detail-modal"
      >
        <h2>核查留档详情</h2>
      </Modal>,
    );
    const dialog = await screen.findByRole("dialog", { name: "核查留档详情" });
    expect(dialog).toHaveAttribute("data-shell", "true");
    expect(dialog.querySelector(".cl-mobile-panel-header")).toBeNull();
    expect(screen.getByRole("heading", { name: "核查留档详情" })).toBeVisible();
  });

  it("retains a failed destructive action for retry without allowing duplicate submits", async () => {
    let reject!: (reason: Error) => void;
    const onOk = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, fail) => {
            reject = fail;
          }),
      )
      .mockResolvedValue(undefined);
    const { result } = renderHook(() => useResponsiveConfirm());
    let answer!: Promise<boolean>;
    act(() => {
      answer = result.current({
        title: "删除检疫批次",
        content: "确认删除？",
        okText: "删除",
        cancelText: "取消",
        danger: true,
        onOk,
        errorContent: () => "批次已更新，请重试",
      });
    });
    const submit = await screen.findByRole("button", { name: "删除" });
    expect(submit).toHaveClass("adm-button-danger");
    fireEvent.click(submit);
    fireEvent.click(submit);
    history.back();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    expect(onOk).toHaveBeenCalledOnce();
    await act(async () => {
      reject(new Error("conflict"));
      await Promise.resolve();
    });
    expect(await screen.findByText("批次已更新，请重试")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(submit);
      expect(await answer).toBe(true);
    });
    expect(onOk).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(submit).not.toBeInTheDocument());
  });

  it("cancels confirmations when their owner retires", async () => {
    const { result, unmount } = renderHook(() => useResponsiveConfirm());
    let answer!: Promise<boolean>;
    act(() => {
      answer = result.current({ title: "替换原件", content: "确认替换？", okText: "替换", cancelText: "返回" });
    });
    const dialog = await screen.findByRole("dialog", { name: "替换原件" });
    unmount();
    expect(await answer).toBe(false);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });
});
