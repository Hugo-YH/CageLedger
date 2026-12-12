import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DialogActivityContext } from "../../state/dialogActivity";
import { ResponsiveImage as Image } from "./ResponsiveImage";

function viewport(mobile: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches: mobile,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("responsive attachment preview", () => {
  it("keeps the desktop Ant image group and lazy image attributes", () => {
    viewport(false);
    render(
      <Image.PreviewGroup images={["/preview/a"]}>
        <Image src="/preview/a" position={0} alt="原件" loading="lazy" decoding="async" />
      </Image.PreviewGroup>,
    );
    const image = screen.getByRole("img", { name: "原件" });
    expect(image.closest(".ant-image")).toBeInTheDocument();
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveAttribute("decoding", "async");
  });

  it("uses only the supplied mobile preview sources and opens the tapped group position", () => {
    viewport(true);
    const urls = ["/api/private/a?preview=1", "/api/private/b?preview=1"];
    render(
      <Image.PreviewGroup images={urls}>
        {urls.map((src, position) => (
          <Image src={src} key={src} position={position} alt={`参考图${position + 1}`} />
        ))}
      </Image.PreviewGroup>,
    );
    const trigger = screen.getByRole("button", { name: "预览 参考图2" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "图片预览" });
    const viewer = within(dialog);
    expect(viewer.getByRole("status")).toHaveTextContent("第 2 张，共 2 张");
    expect(viewer.getByRole("button", { name: "下一张" })).toBeDisabled();
    const frames = [...dialog.querySelectorAll(".adm-image-viewer-content img")];
    expect(frames.map((frame) => frame.getAttribute("src"))).toEqual(urls);
    fireEvent.click(viewer.getByRole("button", { name: "上一张" }));
    expect(viewer.getByRole("status")).toHaveTextContent("第 1 张，共 2 张");
    fireEvent.error(frames[0]);
    expect(viewer.getByRole("status")).toHaveTextContent("图片加载失败");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(dialog).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("supports controlled inspection previews without a duplicate thumbnail and retires with its owner", () => {
    viewport(true);
    const changed = vi.fn();
    const view = (active: boolean) => (
      <DialogActivityContext.Provider value={active}>
        <Image
          src="/preview/inspection"
          alt="现场照片预览"
          style={{ display: "none" }}
          preview={{ open: true, onOpenChange: changed }}
        />
      </DialogActivityContext.Provider>
    );
    const { rerender } = render(view(true));
    const dialog = screen.getByRole("dialog", { name: "图片预览" });
    expect(screen.queryByRole("button", { name: "预览 现场照片预览" })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭预览" }));
    expect(changed).toHaveBeenCalledExactlyOnceWith(false);
    rerender(view(false));
    expect(dialog).not.toBeInTheDocument();
  });
});
