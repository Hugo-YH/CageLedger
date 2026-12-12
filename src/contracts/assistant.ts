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
  sheetId?: string;
};

export type AssistantCell = string | number | boolean | null;
export type AssistantRoom = { id: string; name: string };
export type AssistantRecord = { token: string; row?: number };
export type AssistantArrivalContext = {
  weekStart: string;
  roomId?: string;
  roomText?: string;
  facility?: string;
  mode?: "all" | "remaining" | "moved";
  detail?: boolean;
  species?: string;
};

export type AssistantFocus = { roomId?: string; record?: AssistantRecord; arrivalContext?: AssistantArrivalContext };
export type AssistantAskOptions = AssistantFocus & { clarificationChoice?: string; pageSize?: number };

export type AssistantQueryResult = {
  dataset: string;
  label: string;
  grain: string;
  columns: Array<{ key: string; label: string; type: string }>;
  rows: Array<Record<string, AssistantCell>>;
  targets?: Array<AssistantTarget | null>;
  nextOffset: number | null;
  matchedCount?: number;
  reference?: string;
  page?: { token: string; offset: number; previousOffset: number | null };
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

export type AssistantAnimalSource = "cage_map" | "quantity_sheets";
export type AssistantCountMetric = "animals" | "cages";
export type AssistantPersonRole = "pi" | "owner";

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
      species?: string;
      feeMetric?: AssistantFeeMetric;
      person: string;
      personRole?: AssistantPersonRole;
      iacuc?: string;
      period: { months: string[]; asOf: string; cutoff: string | null };
      groups: AssistantFeeGroup[];
      notes?: string[];
    }
  | {
      kind: "current_animals";
      countMetric?: AssistantCountMetric;
      person: string;
      personRole?: AssistantPersonRole;
      iacuc?: string;
      source?: AssistantAnimalSource;
      species?: string;
      period: { asOf: string; month?: string; recordedThrough?: string | null };
      groups: Array<{
        pi: string;
        recordedAnimals: number | null;
        recordedCages?: number | null;
        activeCages?: number | null;
        missingCages?: number | null;
        recordCount?: number;
        missingCount?: number;
        missingCageCount?: number;
      }>;
      notes?: string[];
      target?: AssistantTarget;
    };

export type AssistantContext = {
  kind: AssistantSummary["kind"];
  roomId?: string;
  person?: string;
  personRole?: AssistantPersonRole;
  group?: string;
  iacuc?: string;
  months?: string[];
  cutoff?: string;
  detail?: "room" | "missing";
  source?: AssistantAnimalSource;
  species?: string;
  ledgerPeriod?: string;
  feeMetric?: AssistantFeeMetric;
  countMetric?: AssistantCountMetric;
};

export type AssistantDialogue = {
  question: string;
  queryToken?: string;
  clarification?: string;
  datasets?: string[];
  transition?: "new" | "refine" | "clarify";
  pending?: { field: string; options?: AssistantClarificationOption[] };
};

export type AssistantAction = Pick<
  AssistantContext,
  "group" | "iacuc" | "detail" | "source" | "personRole" | "countMetric"
> & {
  month?: string;
};

export type AssistantFollowUp = { label: string } & (
  { action: AssistantAction } | { question: string; continuesPrevious?: true; clearRoom?: true }
);

export type AssistantEvidenceItem = {
  label: string;
  basis: string;
  unit: string;
  period?: string;
  resultIndexes?: number[];
};

export type AssistantEvidence = {
  items?: AssistantEvidenceItem[];
  basis: string;
  completeness: "complete" | "partial" | "empty" | "unknown";
  dataCompleteness?: AssistantEvidence["completeness"];
  coverage?: "complete" | "paged";
  reviewStatus?: "not_required" | "verified" | "unavailable";
  scopeLabels?: string[];
  missing?: string[];
  detailMode?: "collapsed" | "expanded";
};

export type AssistantClarificationOption = { id: string; label: string };
export type AssistantClarification = {
  title: string;
  description?: string;
  field?: string;
  options?: AssistantClarificationOption[];
};

export type AssistantAnswer = {
  requestId?: string;
  answer: string;
  textFormat?: "markdown";
  results: AssistantQueryResult[];
  clarification?: AssistantClarification;
  summary?: AssistantSummary;
  evidence?: AssistantEvidence;
  arrivalContext?: AssistantArrivalContext;
  context?: AssistantContext;
  dialogue?: AssistantDialogue;
  followUps?: AssistantFollowUp[];
};

export type AssistantQueryProgress = { type: "progress"; stage: string; label: string };

export type AssistantQueryEvent =
  | AssistantQueryProgress
  | { type: "answer"; answer: AssistantAnswer }
  | { type: "error"; status: number; message: string; requestId?: string; code?: string };
