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

export type ReportRoom = { id: string; name: string; facility: string; facilityName: string; area: string };
export interface RoomCages extends ReportRoom {
  cageDays: number | null;
  closing: number | null;
  share: number | null;
}
interface CageTotals {
  days: (number | null)[];
  average: number | null;
  closing: number | null;
  cageDays: number | null;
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
  version: string;
  options: { rooms: ReportRoom[] };
  sheetCount: number;
  recordedDays: number;
  partialDays: number;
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
