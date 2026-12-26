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
export interface CageTrendDay {
  animals: number | null;
  missingAnimals: number;
  date: string;
  dateType: string;
  cages: number | null;
  derivedCages: number | null;
  missingCages: number;
}
export interface ClosingGroup {
  name: string;
  facilityName: string;
  cages: number | null;
  registered: number | null;
  derivedCages: number | null;
  missingCages: number;
}
export interface GroupLoad {
  pi: string;
  cageDays: number | null;
  animalDays: number | null;
  iacucCount: number | null;
}
export interface LoadGroup {
  name: string;
  facilityName: string;
  roomId: string;
  species: string;
  cageDays: number | null;
  animalDays: number | null;
  sheetCount: number;
}
export interface HusbandryCharts {
  peakRooms: Array<{
    roomId: string;
    roomName: string;
    facilityName: string;
    scopePeakCages: number | null;
    scopePeakMissing: number;
  }>;
  roomLoad: LoadGroup[];
  speciesLoad: LoadGroup[];
  leadingGroups: GroupLoad[];
  leadingAnimalGroups: GroupLoad[];
  days: CageTrendDay[];
  rooms: ClosingGroup[];
  species: ClosingGroup[];
  islandSpecies: ClosingGroup[];
  derivedCages: number | null;
  conflicts: number;
  before: Record<"cages" | "cageDays" | "recordedAvgCages" | "recordedMaxCages", number | null>;
}
export interface HusbandryReport {
  charts: HusbandryCharts;
  insights: { comparison: string; peak: string };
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
