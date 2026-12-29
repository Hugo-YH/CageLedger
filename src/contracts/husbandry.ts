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
export type ReportRow = Record<string, string | number | null>;

export interface CageMonthFilters {
  period: string;
  facilities: string[];
  roomIds: string[];
}

export interface RoomMonthlyExport {
  layout: "roomMonthly";
  archive: boolean;
}

export type ReportRoom = {
  id: string;
  name: string;
  displayName?: string;
  facility: string;
  facilityName: string;
  area: string;
};
export interface RoomCages extends ReportRoom {
  opening: number | null;
  average: number | null;
  cageDays: number | null;
  closing: number | null;
  share: number | null;
}
export interface DailyBalances {
  days: (number | null)[];
  opening: number | null;
  recordedDays: number;
  partialDays: number;
  average: number | null;
  closing: number | null;
}
export interface CageTotals extends DailyBalances {
  cageDays: number | null;
  closingComplete: boolean;
  animals: DailyBalances;
  added: (number | null)[];
  removed: (number | null)[];
  sheetCount: number;
  movementMissingSheets: number;
}
export interface ProtocolCages extends CageTotals {
  iacuc: string;
  owner: string;
  rooms: RoomCages[];
  share: number | null;
}
export interface PrincipalCages extends CageTotals {
  pi: string;
  share: number | null;
  protocols: ProtocolCages[];
}
export interface MonthlyCages extends CageTotals {
  period: string;
  asOf: string;
  inventoryDays: number[];
  version: string;
  options: { rooms: ReportRoom[] };
  principals: PrincipalCages[];
}

export interface IsolationEvent {
  sourceId: string;
  revision: string;
  date: string;
  kind: string;
  quantity: number;
  notes: string;
}
