import type {
  AssistantAction,
  AssistantAnswer,
  AssistantAskOptions,
  AssistantContext,
  AssistantDialogue,
  AssistantMessage,
  AssistantRecord,
  AssistantRoom,
} from "../../../contracts/assistant";

export const QUESTION_LIMIT = 500;

type AnsweredTurn = AssistantAnswer & {
  status: "answered";
  question: string;
  previousQuestion?: string;
  room?: AssistantRoom;
  parent: number;
  submission?: "scoped" | "standalone";
};
export type Turn = AnsweredTurn | { status: "failed" | "stopped"; attempt: QueryAttempt; error?: QueryFailure };
export type Submission =
  | { context: AssistantContext; action: AssistantAction; dialogue?: AssistantDialogue; turnIndex: number }
  | { turnIndex: number; clearRoom?: boolean; clarificationChoice?: string }
  | { standalone: true; clearRoom?: boolean };
export type ResultFocus = { record: AssistantRecord; turnIndex: number; label: string };
export type QueryAttempt = {
  question: string;
  anchor: number;
  history: AssistantMessage[];
  dialogue?: AssistantDialogue;
  context?: AssistantContext;
  action?: AssistantAction;
  room?: AssistantRoom;
  focus?: ResultFocus;
  options?: AssistantAskOptions;
  standalone?: boolean;
  scoped?: boolean;
  anchored?: boolean;
  fromDraft?: boolean;
  selectedBranch?: boolean;
};
export type QueryFailure = { message: string; status?: number; requestId?: string };
