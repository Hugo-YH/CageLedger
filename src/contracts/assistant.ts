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

export type AssistantAnswer = {
  answer: string;
  results: AssistantQueryResult[];
};
