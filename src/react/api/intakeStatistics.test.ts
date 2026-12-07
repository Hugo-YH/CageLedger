import { afterEach, expect, it, vi } from "vitest";

import { requestJson } from "./client";
import { fetchIntakeStatistics } from "./intakeStatistics";

vi.mock("./client", () => ({ requestJson: vi.fn() }));
afterEach(() => vi.resetAllMocks());

it("requests all selected versions within one server snapshot, including cross-page selections", async () => {
  const controller = new AbortController();
  const items = Array.from({ length: 601 }, (_, index) => ({ id: `batch-${index}`, updatedAt: `version-${index}` }));
  vi.mocked(requestJson).mockResolvedValue({ items });
  await expect(fetchIntakeStatistics(items, controller.signal)).resolves.toEqual(items);
  expect(requestJson).toHaveBeenCalledOnce();
  const [url, options] = vi.mocked(requestJson).mock.calls[0];
  expect(url).toBe("/api/intake-batches/statistics-data");
  expect(options?.method).toBe("POST");
  expect(options?.signal).toBe(controller.signal);
  expect(JSON.parse(String(options?.body))).toEqual({
    ids: items.map(({ id }) => id),
    expectedVersions: Object.fromEntries(items.map(({ id, updatedAt }) => [id, updatedAt])),
  });
});

it.each([[{ id: "first" }], [{ id: "second" }, { id: "first" }]])(
  "rejects incomplete or reordered projections (%j)",
  async (...items) => {
    vi.mocked(requestJson).mockResolvedValue({ items });
    await expect(
      fetchIntakeStatistics([
        { id: "first", updatedAt: "1" },
        { id: "second", updatedAt: "2" },
      ]),
    ).rejects.toThrow("未能获取全部所选批次");
  },
);

it("propagates a snapshot read failure instead of presenting a copyable partial report", async () => {
  vi.mocked(requestJson).mockRejectedValue(new Error("所选批次已更新"));
  await expect(fetchIntakeStatistics([{ id: "first", updatedAt: "1" }])).rejects.toThrow("所选批次已更新");
});
