export type PurchaseLink = {
  sourceId: string;
  batchNo: string;
  version: string;
  receiptDate: string;
  expectedDate: string;
  quantity: number | null;
  verified: boolean;
  batchId?: string;
};
export type PurchaseCandidate = PurchaseLink & {
  remaining: number | null;
  auto: boolean;
  future: boolean;
  multiple: boolean;
  ambiguous: boolean;
  issue: string;
};
export type HusbandrySave = {
  ignoredPurchases?: string[];
  status?: "current" | "pending" | "confirmed";
  actor?: string;
  at?: string;
  animals?: number | null;
  cages?: number | null;
  confirm?: boolean;
  token?: string;
};
export type BalanceReview = {
  opening: number | null;
  animals: number | null;
  cages: number | null;
  theoretical: number | null;
  purchased: number | null;
  split: number | null;
  transferIn: number | null;
  transferOut: number | null;
  sampled: number | null;
  deaths: number | null;
  issues: string[];
  canConfirm: boolean;
  monthEnd: boolean;
  token: string;
};
export type ReportFilters = {
  period: string;
  facility?: string;
  roomId?: string;
  species?: string;
  iacuc?: string;
  pi?: string;
};
export type ReportRow = Record<string, string | number | null>;
export interface ReportSection {
  key: string;
  label: string;
  columns: Array<{ key: string; label: string }>;
  total: number;
  rows: ReportRow[];
}
export interface HusbandryReport {
  period: string;
  asOf: string;
  undatedReceipts: number;
  today: string;
  version: string;
  pageSize: number;
  sections: ReportSection[];
  options: Record<"roomId" | "species" | "pi" | "iacuc", Array<{ label: string; value: string }>>;
}
export interface IsolationEvent {
  sourceId: string;
  revision: string;
  date: string;
  kind: string;
  quantity: number;
  notes: string;
}
