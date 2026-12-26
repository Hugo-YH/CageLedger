import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useIntakeImagePreviews } from "./useIntakeImagePreviews";
import { useIntakeRecognition } from "./useIntakeRecognition";

describe("intake recognition images", () => {
  it("freezes stable original-image inputs across snapshots and additions without reviving removed files", async () => {
    const { result } = renderHook(() => useIntakeRecognition(() => {}));
    await act(async () => {
      await result.current.addFiles([new File(["one"], "one.png", { type: "image/png" })]);
    });
    const captured = result.current.snapshot();
    expect(result.current.snapshot()[0]).toBe(captured[0]);
    expect(Object.isFrozen(captured[0])).toBe(true);
    await act(async () => {
      await result.current.addFiles([new File(["two"], "two.png", { type: "image/png" })]);
    });
    expect(result.current.snapshot()[0]).toBe(captured[0]);
    expect(captured).toHaveLength(1);
    act(() => result.current.remove(result.current.images[0].key));
    expect(result.current.snapshot().map((image) => image.name)).toEqual(["two.png"]);
    expect(captured[0].name).toBe("one.png");
    act(() => result.current.reset());
    expect(result.current.snapshot()).toEqual([]);
  });
  it("adds and removes images, rejects invalid input without losing previous images", async () => {
    const onChange = vi.fn();
    const { result } = renderHook(() => useIntakeRecognition(onChange));
    await act(async () => {
      await result.current.addFiles([new File(["png"], "one.png", { type: "image/png" })]);
    });
    expect(result.current.images).toHaveLength(1);
    await act(async () => {
      await result.current.addFiles([new File(["svg"], "unsafe.svg", { type: "image/svg+xml" })]);
    });
    expect(result.current.images).toHaveLength(1);
    expect(result.current.error).toContain("PNG");
    act(() => result.current.remove(result.current.images[0].key));
    expect(result.current.images).toHaveLength(0);
    expect(onChange).toHaveBeenCalledTimes(3);
  });
  it("aborts and invalidates a request after a draft change while retaining images", async () => {
    const { result } = renderHook(() => useIntakeRecognition(() => {}));
    await act(async () => {
      await result.current.addFiles([new File(["png"], "one.png", { type: "image/png" })]);
    });
    let request: ReturnType<typeof result.current.begin> = null;
    act(() => {
      request = result.current.begin();
    });
    expect(request!.isCurrent()).toBe(true);
    act(() => result.current.invalidate());
    expect(request!.signal.aborted).toBe(true);
    expect(request!.isCurrent()).toBe(false);
    expect(result.current.images).toHaveLength(1);
  });
});

describe("large original previews", () => {
  function largeFile() {
    return new File([new Uint8Array(1024 ** 2)], "large.png", { type: "image/png" });
  }

  function objectUrls() {
    let id = 0;
    const create = vi.fn(() => `blob:original-${++id}`);
    const revoke = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = revoke;
      },
    );
    return { create, revoke };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reads large files without Base64 and shares each original URL until its last view exits", async () => {
    const { create, revoke } = objectUrls();
    const encoded = vi.spyOn(FileReader.prototype, "readAsDataURL");
    const file = largeFile();
    const draft = renderHook(() => useIntakeRecognition(() => {}));
    await act(() => draft.result.current.addFiles([file]));
    expect(create).toHaveBeenCalledWith(file);
    expect(encoded).not.toHaveBeenCalled();
    const images = draft.result.current.images;
    const captured = draft.result.current.snapshot();
    expect(captured[0]).toBe(draft.result.current.snapshot()[0]);
    expect(Object.isFrozen(captured[0])).toBe(true);
    expect(captured[0].dataUrl).toBe("blob:original-1");
    const editor = renderHook(() => useIntakeImagePreviews(images));
    const review = renderHook(() => useIntakeImagePreviews(captured));
    act(() => draft.result.current.remove(images[0].key));
    editor.unmount();
    expect(revoke).not.toHaveBeenCalled();
    review.unmount();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:original-1");
    draft.unmount();
    expect(revoke).toHaveBeenCalledOnce();
  });

  it("releases only large previews on reset and unmount and leaves small image URLs intact", async () => {
    const { revoke } = objectUrls();
    const { result, unmount } = renderHook(() => useIntakeRecognition(() => {}));
    const small = new File(["png"], "small.png", { type: "image/png" });
    await act(() => result.current.addFiles([small, largeFile()]));
    expect(result.current.snapshot().map((item) => item.dataUrl)).toEqual([
      "data:image/png;base64,cG5n",
      "blob:original-1",
    ]);
    act(() => result.current.reset());
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:original-1");
    await act(() => result.current.addFiles([largeFile()]));
    unmount();
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenLastCalledWith("blob:original-2");
  });

  it("discards a partial batch when creating a preview fails, keeping the earlier draft", async () => {
    const { create, revoke } = objectUrls();
    const { result, unmount } = renderHook(() => useIntakeRecognition(() => {}));
    await act(() => result.current.addFiles([largeFile()]));
    const before = result.current.snapshot();
    create.mockReturnValueOnce("blob:partial").mockImplementationOnce(() => {
      throw new Error("object URL unavailable");
    });
    await act(() => result.current.addFiles([largeFile(), largeFile()]));
    expect(result.current.error).toContain("读取失败");
    expect(result.current.reading).toBe(false);
    expect(result.current.snapshot()).toEqual(before);
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:partial");
    unmount();
    expect(revoke).toHaveBeenLastCalledWith("blob:original-1");
  });

  it("doesn't allocate URLs for a stale read or a batch with a failed read", async () => {
    const { create } = objectUrls();
    const readers: FileReader[] = [];
    vi.spyOn(FileReader.prototype, "readAsArrayBuffer").mockImplementation(function (this: FileReader) {
      readers.push(this);
    });
    const { result } = renderHook(() => useIntakeRecognition(() => {}));
    const file = largeFile();
    function finish(reader: FileReader) {
      Object.defineProperty(reader, "result", { value: new ArrayBuffer(file.size) });
      reader.dispatchEvent(new ProgressEvent("load"));
    }
    await act(async () => {
      const stale = result.current.addFiles([file]);
      result.current.reset();
      finish(readers[0]);
      await stale;
    });
    expect(result.current.error).toBe("");
    await act(async () => {
      const invalid = result.current.addFiles([file, largeFile()]);
      finish(readers[1]);
      readers[2].dispatchEvent(new ProgressEvent("error"));
      await invalid;
    });
    expect(result.current.error).toContain("读取失败");
    expect(result.current.reading).toBe(false);
    expect(result.current.images).toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
  });
});

it("keeps both batches when images are added before earlier reads finish", async () => {
  const readers: FileReader[] = [];
  class DeferredReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL() {
      readers.push(this as unknown as FileReader);
    }
  }
  vi.stubGlobal("FileReader", DeferredReader);
  try {
    const { result } = renderHook(() => useIntakeRecognition(() => {}));
    let first: Promise<void> = Promise.resolve();
    let second: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.addFiles([new File(["one"], "one.png", { type: "image/png" })]);
      second = result.current.addFiles([new File(["two"], "two.png", { type: "image/png" })]);
    });
    expect(result.current.reading).toBe(true);
    await act(async () => {
      Object.defineProperty(readers[1], "result", { value: "data:image/png;base64,dHdv" });
      (readers[1].onload as (() => void) | null)?.();
      await second;
    });
    expect(result.current.reading).toBe(true);
    await act(async () => {
      Object.defineProperty(readers[0], "result", { value: "data:image/png;base64,b25l" });
      (readers[0].onload as (() => void) | null)?.();
      await first;
    });
    expect(result.current.reading).toBe(false);
    expect(result.current.images.map((image) => image.name).sort()).toEqual(["one.png", "two.png"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("ignores a late file read after reset and does not apply a stale recognition request", async () => {
  const readers: FileReader[] = [];
  class DeferredReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    readAsDataURL() {
      readers.push(this as unknown as FileReader);
    }
  }
  vi.stubGlobal("FileReader", DeferredReader);
  try {
    const { result } = renderHook(() => useIntakeRecognition(() => {}));
    let load: Promise<void> = Promise.resolve();
    let request: ReturnType<typeof result.current.begin> = null;
    act(() => {
      request = result.current.begin();
      load = result.current.addFiles([new File(["x"], "x.png", { type: "image/png" })]);
    });
    expect(request!.isCurrent()).toBe(false);
    act(() => result.current.reset());
    await act(async () => {
      Object.defineProperty(readers[0], "result", { value: "data:image/png;base64,eA==" });
      (readers[0].onload as (() => void) | null)?.();
      await load;
    });
    expect(result.current.images).toHaveLength(0);
    expect(result.current.reading).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
