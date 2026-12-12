import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InspectionReferenceImages } from "./InspectionReferenceImages";
import type { InspectionReferenceImageRow } from "../../../domain/inspectionCatalog";

const upload = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));
vi.mock("../../api/animalManagement", () => ({ useUploadInspectionCatalogImage: () => upload }));
vi.mock("../../hooks/useOperationFeedback", () => ({ useOperationFeedback: () => ({ success: vi.fn() }) }));
vi.mock("../../components/ui/ResponsiveImage", () => ({
  ResponsiveImage: ({ alt }: { alt: string }) => <span>{alt}</span>,
}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 767px)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  upload.mutate.mockReset();
});

it("replaces a single mobile reference in place and keeps captions edited during transfer", () => {
  const original = [
    { url: "/api/animal-inspection-reference/first.jpg", desc: "第一张" },
    { url: "/api/animal-inspection-reference/second.jpg", desc: "第二张" },
  ];
  const update = vi.fn();
  const pending = vi.fn();
  function Harness() {
    const [rows, setRows] = useState<InspectionReferenceImageRow[]>(original);
    return (
      <InspectionReferenceImages
        value={rows}
        onUploading={pending}
        onChange={(next) => {
          update(next);
          setRows(next);
        }}
      />
    );
  }
  render(<Harness />);
  const photo = new File(["image"], "replacement.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("替换图片 2"), { target: { files: [photo] } });
  expect(upload.mutate).toHaveBeenCalledOnce();
  expect(upload.mutate.mock.calls[0][0]).toBe(photo);
  expect(pending).toHaveBeenCalledWith(true);
  fireEvent.change(screen.getByLabelText("参考图 2 的图片说明"), { target: { value: "新说明" } });
  const transfer = upload.mutate.mock.calls[0][1];
  const url = "/api/animal-inspection-reference/replacement.jpg";
  act(() => {
    transfer.onSuccess({ url });
    transfer.onSettled();
  });
  expect(pending).toHaveBeenLastCalledWith(false);
  expect(update).toHaveBeenLastCalledWith([original[0], { url, desc: "新说明" }]);
});
