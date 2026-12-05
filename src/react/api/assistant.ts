import type {
  AssistantAction,
  AssistantAnswer,
  AssistantAskOptions,
  AssistantContext,
  AssistantDialogue,
  AssistantMessage,
  AssistantQueryEvent,
  AssistantQueryProgress,
  AssistantQueryResult,
} from "../../contracts/assistant";
import { ApiError, requestJson } from "./client";

const progressMediaType = "application/x-ndjson";

function streamError(response: Response, message: string, code: string) {
  return new ApiError(message, response.status, {}, { code, requestId: response.headers.get("X-Request-ID") });
}

function readQueryEvent(line: string, response: Response): AssistantQueryEvent {
  const invalid = () => streamError(response, "助手返回的查询进度格式无效，请重试。", "INVALID_ASSISTANT_STREAM");
  let event: AssistantQueryEvent;
  try {
    event = JSON.parse(line) as AssistantQueryEvent;
  } catch {
    throw invalid();
  }
  if (event?.type === "progress" && typeof event.stage === "string" && typeof event.label === "string") return event;
  if (event?.type === "answer" && typeof event.answer?.answer === "string" && Array.isArray(event.answer.results))
    return event;
  if (event?.type === "error" && Number.isInteger(event.status) && typeof event.message === "string") return event;
  throw invalid();
}

async function readQueryStream(
  response: Response,
  signal: AbortSignal,
  onProgress: (progress: AssistantQueryProgress) => void,
) {
  const reader = response.body?.getReader();
  const interrupted = () => streamError(response, "助手查询连接已中断，请重试。", "INCOMPLETE_ASSISTANT_STREAM");
  if (!reader) throw interrupted();
  const decoder = new TextDecoder();
  let remaining = "";
  let terminalReceived = false;

  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read().catch((error: unknown) => {
        if (signal.aborted) throw error;
        throw interrupted();
      });
      signal.throwIfAborted();
      const lines = (remaining + decoder.decode(value, { stream: !done })).split("\n");
      remaining = done ? "" : (lines.pop() ?? "");
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = readQueryEvent(line, response);
        if (event.type === "progress") {
          onProgress(event);
          continue;
        }
        terminalReceived = true;
        if (event.type === "answer") return event.answer;
        throw new ApiError(event.message, event.status, event, { requestId: response.headers.get("X-Request-ID") });
      }
      if (done) throw interrupted();
    }
  } finally {
    if (!terminalReceived) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function askAssistant(
  question: string,
  history: AssistantMessage[],
  signal: AbortSignal,
  context?: AssistantContext,
  action?: AssistantAction,
  onProgress?: (progress: AssistantQueryProgress) => void,
  dialogue?: AssistantDialogue,
  options?: AssistantAskOptions,
) {
  return requestJson<AssistantAnswer>(
    "/api/assistant/ask",
    {
      method: "POST",
      headers: onProgress ? { Accept: progressMediaType } : undefined,
      body: JSON.stringify({ question, history, context, action, dialogue, ...options }),
      signal,
    },
    (response) => {
      const mediaType = response.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
      if (onProgress && mediaType === progressMediaType) return readQueryStream(response, signal, onProgress);
      return undefined;
    },
  );
}

export function loadAssistantPage(token: string, offset: number, signal: AbortSignal) {
  return requestJson<AssistantQueryResult>("/api/assistant/query/page", {
    method: "POST",
    body: JSON.stringify({ token, offset }),
    signal,
  });
}
