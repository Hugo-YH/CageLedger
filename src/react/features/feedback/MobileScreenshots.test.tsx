import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UploadFile } from "antd";
import { useState } from "react";
import { MobileAttachments, MobileScreenshots } from "./MobileScreenshots";
import { screenshotMessage, validScreenshot } from "./feedbackScreenshots";

beforeEach(() => {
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
});

function createScreenshot(name: string, type = "image/png") {
  return new File(["original"], name, { type });
}

it("stages original images once, rejects unsupported types and keeps the five-file limit", async () => {
  const changed = vi.fn();
  const error = vi.fn();
  function Harness() {
    const [files, setFiles] = useState<UploadFile[]>([]);
    return (
      <MobileScreenshots
        files={files}
        canAdd
        canRemove
        onFiles={(next) => {
          setFiles(next);
          changed(next);
        }}
        onError={error}
      />
    );
  }
  render(<Harness />);
  const first = createScreenshot("截图一.png");
  const second = createScreenshot("截图二.webp", "image/webp");
  const invalid = createScreenshot("非图片.txt", "text/plain");
  fireEvent.change(screen.getByLabelText("选择截图"), { target: { files: [first, invalid, second] } });
  await screen.findByText(first.name);
  expect(changed).toHaveBeenCalledOnce();
  expect(changed.mock.calls[0][0][0].originFileObj).toBe(first);
  expect(changed.mock.calls[0][0][1].originFileObj).toBe(second);
  expect(error).toHaveBeenCalledWith(screenshotMessage);
  expect(screen.queryByText(invalid.name)).toBeNull();
  fireEvent.change(screen.getByLabelText("选择截图"), {
    target: { files: ["三", "四", "五", "六"].map((s) => createScreenshot("截图" + s + ".png")) },
  });
  await waitFor(() => expect(screen.queryByLabelText("选择截图")).toBeNull());
  expect(screen.getAllByRole("button", { name: /移除/ })).toHaveLength(5);
  expect(screen.queryByText("截图六.png")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "移除 截图一.png" }));
  expect(screen.getByLabelText("选择截图")).toBeInTheDocument();
  expect(screen.queryByText(first.name)).toBeNull();
  expect(changed.mock.calls[2][0][0].uid).toBe(changed.mock.calls[0][0][1].uid);
});

it("accepts exactly 10 MiB and rejects larger images", () => {
  const file = createScreenshot("size.jpg", "image/jpeg");
  Object.defineProperty(file, "size", { value: 10 * 1024 * 1024, configurable: true });
  expect(validScreenshot(file)).toBe(true);
  Object.defineProperty(file, "size", { value: 10 * 1024 * 1024 + 1 });
  expect(validScreenshot(file)).toBe(false);
});

it("does not request attachment bytes before preview or expose an external image URL", () => {
  const local = { id: "abc", url: "/api/feedback/attachments/abc", name: "内部.png", mime: "image/png", size: 16 };
  const remote = { ...local, id: "def", url: "https://example.test/remote.png", name: "外部.png" };
  const { container } = render(<MobileAttachments attachments={[local, remote]} />);
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("button", { name: "预览 内部.png" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "预览 外部.png" })).toBeNull();
  expect(screen.getByRole("link")).toHaveAttribute("href", local.url);
});
