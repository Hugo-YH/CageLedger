import type { AssistantAction, AssistantAnswer, AssistantContext, AssistantMessage } from "../../contracts/assistant";
import { requestJson } from "./client";

export function askAssistant(
  question: string,
  history: AssistantMessage[],
  signal: AbortSignal,
  context?: AssistantContext,
  action?: AssistantAction,
) {
  return requestJson<AssistantAnswer>("/api/assistant/ask", {
    method: "POST",
    body: JSON.stringify({ question, history, context, action }),
    signal,
  });
}
