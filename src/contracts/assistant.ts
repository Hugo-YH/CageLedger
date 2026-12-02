export type AssistantMessage = {
  role: "user" | "assistant";
  content: string;
};

export type AssistantTarget = {
  view: string;
  roomId?: string;
  rackId?: string;
  slotId?: string;
  taskId?: string;
  workflowId?: string;
};

export type AssistantCell = string | number | boolean | null;

export type AssistantQueryResult = {
  dataset: string;
  label: string;
  grain: string;
  columns: Array<{ key: string; label: string; type: string }>;
  rows: Array<Record<string, AssistantCell>>;
  targets?: Array<AssistantTarget | null>;
  nextOffset: number | null;
};

export type AssistantFeeMonth = {
  month: string;
  grossAmount: number | null;
  supportAmount: number | null;
  payableAmount: number | null;
  status: "ready" | "partial" | "error" | "no_record";
  source: "frozen" | "live" | null;
  target?: AssistantTarget;
  note?: string;
};

export type AssistantFeeMetric = "grossAmount" | "supportAmount" | "payableAmount";

export type AssistantFeeGroup = {
  pi: string;
  rows: AssistantFeeMonth[];
  coverage: {
    requestedMonths: number;
    recordedMonths: number;
    frozenMonths: number;
    liveMonths: number;
    noRecordMonths: number;
    errorMonths: number;
  };
  amounts: Record<
    AssistantFeeMetric,
    { knownSubtotal: number | null; completeTotal: number | null; knownMonths: number }
  >;
};

export type AssistantSummary =
  | {
      kind: "feeding_fee";
      person: string;
      iacuc?: string;
      period: { months: string[]; asOf: string; cutoff: string | null };
      groups: AssistantFeeGroup[];
    }
  | {
      kind: "current_animals";
      person: string;
      iacuc?: string;
      period: { asOf: string };
      groups: Array<{ pi: string; recordedAnimals: number | null; activeCages: number; missingCages: number }>;
    };

export type AssistantContext = {
  kind: AssistantSummary["kind"];
  person: string;
  group?: string;
  iacuc?: string;
  months?: string[];
  cutoff?: string;
  detail?: "room" | "missing";
};

export type AssistantAction = Pick<AssistantContext, "group" | "iacuc" | "detail"> & { month?: string };

export type AssistantFollowUp = { label: string; action: AssistantAction };

export type AssistantAnswer = {
  answer: string;
  results: AssistantQueryResult[];
  summary?: AssistantSummary;
  context?: AssistantContext;
  followUps?: AssistantFollowUp[];
};
