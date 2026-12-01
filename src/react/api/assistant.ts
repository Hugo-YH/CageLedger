import type { AssistantAnswer, AssistantMessage } from "../../contracts/assistant";
import { requestJson } from "./client";

export function askAssistant(question: string, history: AssistantMessage[], signal: AbortSignal) {
  return requestJson<AssistantAnswer>("/api/assistant/ask", {
    method: "POST",
    body: JSON.stringify({ question, history }),
    signal,
  });
}
