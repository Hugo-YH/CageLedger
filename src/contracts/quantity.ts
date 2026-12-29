import type { HusbandrySave, PurchaseLink } from "./husbandry";
export type BillingUnit = "cage_day" | "animal_day";

export interface QuantitySheetPaperAttachment {
  sheetId: string;
  fileName: string;
}

export interface CustomBillingSegment {
  id: string;
  startDate: string;
  endDate: string;
  /** Missing mode on older payloads is inferred from quantity; null means the full daily balance. */
  quantityMode?: "fixed" | "all";
  quantity: number | null;
  unitPrice: number | null;
  note: string;
}

export interface QuantitySheetRow {
  purchase?: PurchaseLink;
  id: string;
  date: string;
  rawDateInput: string;
  addedCount: number | null;
  addedType: string;
  transferInFromIacuc: string;
  removedCount: number | null;
  removedType: string;
  transferOutToIacuc: string;
  animalCount: number | null;
  cageCount: number | null;
  handler: string;
  balanceSource: "auto" | "manual";
  notes: string;
  transferSourceSheetId?: string;
  transferSourceIacuc?: string;
  transferMirrorContrib?: Record<string, unknown> | null;
}

export interface QuantitySheet {
  husbandry?: HusbandrySave;
  /** Server snapshot for editing a cage-only sheet. Excluded from recorded balances. */
  readonly openingAnimalReference?: { date: string; animalCount: number };
  id: string;
  month: string;
  roomId: string;
  roomName: string;
  /** 最后保存统计表的登录用户显示姓名。 */
  manager: string;
  /** 保存时对应房间配置的房间管理员快照。 */
  roomManager: string;
  iacuc: string;
  project: string;
  pi: string;
  owner: string;
  contact: string;
  funding: string;
  preferredFreeCages: number | null;
  freeCagePriority: number | null;
  tierCagePriority: number | null;
  fullExemption: boolean;
  customBillingSegments: CustomBillingSegment[];
  /** Legacy whole-sheet custom-price fields retained for existing payloads. */
  customBillingEnabled: boolean;
  customUnitPrice: number | null;
  billingUnit: BillingUnit;
  animalDetailEnabled: boolean;
  initialAnimalCount: number;
  initialCageCount: number;
  pageCount: number;
  rows: QuantitySheetRow[];
  updatedAt: string;
  paperAttachment?: QuantitySheetPaperAttachment | null;
  lockedForSettlement?: boolean;
}

/** Fields projected by the paginated list; full rows are fetched only for editing and printing. */
export type QuantitySheetListItem = Omit<
  Pick<
    QuantitySheet,
    | "id"
    | "month"
    | "iacuc"
    | "roomId"
    | "roomName"
    | "manager"
    | "roomManager"
    | "project"
    | "pi"
    | "owner"
    | "contact"
    | "funding"
    | "initialCageCount"
    | "initialAnimalCount"
    | "billingUnit"
    | "updatedAt"
    | "paperAttachment"
    | "lockedForSettlement"
  >,
  "billingUnit"
> & { billingUnit: BillingUnit | "" };

export interface QuantitySheetListParams {
  limit: number;
  offset: number;
  sortKey?: string;
  sortDir?: "asc" | "desc";
  columnFilters?: Record<string, string[]>;
  personFilterMode?: "individual";
}

export interface QuantitySheetWritePayload {
  sheet: QuantitySheet;
  expectedUpdatedAt: string;
  removePaperAttachment?: boolean;
}

export interface QuantitySheetWriteResponse {
  item: QuantitySheet;
  affectedItems?: QuantitySheet[];
}

export interface QuantitySheetOpeningBalance {
  date: string;
  animalCount: number | null;
  cageCount: number | null;
}
