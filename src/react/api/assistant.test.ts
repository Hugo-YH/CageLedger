import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { askAssistant } from "./assistant";

const endpointType = "application/x-ndjson; charset=utf-8";
const fetchMock = vi.fn<typeof fetch>();
const answer = { answer: "查询完成", results: [] };
const progress = { type: "progress", stage: "reading", label: "正在读取业务记录" } as const;
const encoder = new TextEncoder();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

it("reads a split UTF-8 progress line before the final answer", async () => {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      writer = controller;
    },
    cancel,
  });
  fetchMock.mockResolvedValueOnce(new Response(stream, { headers: { "Content-Type": endpointType } }));
  const receiveProgress = vi.fn();
  const response = askAssistant("查空笼位", [], new AbortController().signal, undefined, undefined, receiveProgress);
  const data = encoder.encode(`${JSON.stringify(progress)}\r\n\n`);
  const split = data.findIndex((byte) => byte >= 128) + 1;
  writer.enqueue(data.slice(0, split));
  writer.enqueue(data.slice(split));
  await vi.waitFor(() => expect(receiveProgress).toHaveBeenCalledExactlyOnceWith(progress));
  expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("Accept")).toBe("application/x-ndjson");
  writer.enqueue(encoder.encode(`${JSON.stringify({ type: "answer", answer })}\n`));
  await expect(response).resolves.toEqual(answer);
  expect(cancel).not.toHaveBeenCalled();
  writer.close();
});

it("accepts the original JSON result without retrying the request", async () => {
  fetchMock.mockResolvedValueOnce(Response.json(answer));
  const receiveProgress = vi.fn();
  await expect(
    askAssistant("查空笼位", [], new AbortController().signal, undefined, undefined, receiveProgress),
  ).resolves.toEqual(answer);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(receiveProgress).not.toHaveBeenCalled();
});

it("preserves the response error status for HTTP JSON and stream errors", async () => {
  const requestId = "d543529c44788eb1";
  fetchMock
    .mockResolvedValueOnce(Response.json({ error: "请重新登录" }, { status: 401 }))
    .mockResolvedValueOnce(
      new Response(
        `${JSON.stringify({ type: "error", status: 503, message: "助手繁忙", code: "ASSISTANT_BUSY", requestId })}\n`,
        { headers: { "Content-Type": endpointType } },
      ),
    );
  const ask = () => askAssistant("查空笼位", [], new AbortController().signal, undefined, undefined, vi.fn());
  await expect(ask()).rejects.toMatchObject({ name: "ApiError", status: 401, message: "请重新登录" });
  await expect(ask()).rejects.toMatchObject({
    name: "ApiError",
    status: 503,
    message: "助手繁忙",
    code: "ASSISTANT_BUSY",
    requestId,
  });
});

it("surfaces interrupted streams without accepting a progress line as the answer", async () => {
  fetchMock.mockResolvedValueOnce(
    new Response(`${JSON.stringify(progress)}\n`, { headers: { "Content-Type": endpointType } }),
  );
  const receiveProgress = vi.fn();
  await expect(
    askAssistant("查空笼位", [], new AbortController().signal, undefined, undefined, receiveProgress),
  ).rejects.toMatchObject({ name: "ApiError", code: "INCOMPLETE_ASSISTANT_STREAM" });
  expect(receiveProgress).toHaveBeenCalledExactlyOnceWith(progress);
});

it("preserves the request ID if the connection breaks after progress", async () => {
  const requestId = "d543529c44788eb1";
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      writer = controller;
      controller.enqueue(encoder.encode(`${JSON.stringify(progress)}\n`));
    },
  });
  fetchMock.mockResolvedValueOnce(
    new Response(stream, { headers: { "Content-Type": endpointType, "X-Request-ID": requestId } }),
  );
  const response = askAssistant("查站内反馈", [], new AbortController().signal, undefined, undefined, () => {
    writer.error(new TypeError("connection reset"));
  });
  await expect(response).rejects.toMatchObject({ code: "INCOMPLETE_ASSISTANT_STREAM", requestId });
});
