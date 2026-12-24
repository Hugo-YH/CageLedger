export type IntakeBatchStatus = "draft" | "pending_print" | "pending_receipt" | "printed" | "received";
export type IntakePurpose = "housing" | "direct_sampling";

/** Identifiers grouped within one appointment; does not assign pairs or quantities. */
export interface IntakeIdentifiers {
  purchaseOrderNos: string[];
  orderNos: string[];
  batchNos: string[];
}

/** Temporary request bytes; never stored in a batch payload or audit record. */
export interface IntakeRecognitionImageInput {
  name: string;
  dataUrl: string;
}

export interface IntakeRecognitionImageRef {
  uploadId: string;
}

/** Short-lived, account-bound upload; neither the reference nor bytes belong in batch fields. */
export interface IntakeRecognitionUpload extends IntakeRecognitionImageRef {
  name: string;
  mime: string;
  size: number;
  sha256: string;
  expiresAt: string;
}

export interface IntakeRecognitionImage {
  id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  url: string;
  createdAt: string;
}

export interface IntakeRecognitionSource {
  /** One-based position in the submitted image list. */
  imageIndex: number;
  kind: "husbandry" | "purchase" | "unknown";
  iacuc?: string;
  batchNo?: string;
  project?: string;
  approvedQuantity?: number | null;
  remainingQuantity?: number | null;
  quantity?: number | null;
  quantityFacts?: {
    lineQuantity?: number | null;
    lineQuantityEvidence?: string;
    giftQuantity?: number | null;
    giftEvidence?: string;
    giftInclusion?: "extra" | "included" | "unknown" | "none";
    giftScope?: "current_item" | "other" | "unknown";
    currentDeliveryQuantity?: number | null;
    currentDeliveryEvidence?: string;
    deferredQuantity?: number | null;
    deferredEvidence?: string;
    purchaseNotes?: string;
  };
  maleQuantity?: number | null;
  femaleQuantity?: number | null;
  reviewNotes?: string;
  husbandryDays?: number | null;
  husbandryMonths?: number | null;
  husbandryPeriodRaw?: string;
  roomName?: string;
  intakePurpose?: IntakePurpose | "";
  finalCardCount?: number | null;
  purchaseOrderNo?: string;
  orderNo?: string;
  productName?: string;
  specification?: string;
  supplier?: string;
  strainRaw?: string;
  sex?: string;
  intakeDate?: string;
  endDate?: string;
}

export interface IntakeRecognitionEvidence {
  imageProcessing?: Array<{
    imageIndex: number;
    version: string;
    applied: boolean;
    sourceSize: number[];
    imageSize: number[];
    cropBox: number[];
    sourceSha256: string;
    imageSha256: string;
  }>;
  extractedText: string;
  warnings: string[];
  fieldSources: Record<string, string>;
  sources?: IntakeRecognitionSource[];
  /** Explicit server rule outcomes; absent on historical recognition evidence. */
  review?: {
    version: 1;
    comparisons: Array<{ key: string; label: string; husbandry: string; purchase: string }>;
    reminders: string[];
  };
  quantityCalculation?: {
    baseQuantity: number | null;
    giftQuantity: number | null;
    addedGiftQuantity: number;
    actualQuantity: number | null;
    formula: string;
    status: "calculated" | "review_required";
    reason: string;
  };
  model?: string;
  images?: IntakeRecognitionImage[];
  /** IDs in this recognition's input order; images also contains older originals. */
  imageIds?: string[];
  inputImages?: Array<{ name: string; sha256: string }>;
  textSupplements?: Array<{ rawMessage: string; appliedFields: string[] }>;
  recognitionRounds?: Array<{
    at: string;
    rawMessage: string;
    appliedFields: string[];
    imageIds: string[];
    evidence: IntakeRecognitionEvidence;
  }>;
}

export interface IntakeAiParseResponse {
  item: Partial<IntakeBatch>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  recognition?: IntakeRecognitionEvidence;
}

export interface IntakeCard {
  id: string;
  index: number;
  label: string;
  suggestedQuantity: string;
  qrId: string;
}

export interface IntakeReceipt {
  id?: string;
  actualReceiptDate: string;
  cardCount?: number;
  actualQuantity?: number;
  issuedCardCount?: number;
  confirmedBy?: string;
  confirmedAt?: string;
  createdAt?: string;
}

export interface IntakeBatch {
  intakePurpose?: IntakePurpose;
  quarantineStatus?: "待接收" | "待检疫" | "检疫中" | "已检疫";
  quarantineBatches?: { id: string; name: string; completedAt: string }[];
  id: string;
  rawMessage: string;
  recognition?: IntakeRecognitionEvidence;
  purchaseOrderNo: string;
  orderNo?: string;
  batchNo: string;
  identifiers?: IntakeIdentifiers;
  iacuc: string;
  supplier: string;
  species: string;
  strainRaw: string;
  strainStandard: string;
  specification?: string;
  sex: string;
  quantity: number | null;
  roomName: string;
  roomMatched: boolean;
  intakeDate: string;
  husbandryDays: number | null;
  /** Calendar-month intent; null means the user has manually selected days/end date. */
  husbandryMonths?: number | null;
  endDate: string;
  project: string;
  pi: string;
  owner: string;
  receiverName: string;
  vetPhone: string;
  notes: string;
  status: IntakeBatchStatus;
  suggestedAnimalsPerCage: number;
  suggestedCardCount: number;
  finalCardCount: number;
  receivedQuantity?: number;
  remainingQuantity?: number;
  confirmedCardCount: number;
  remainingCardCount: number;
  receipts: IntakeReceipt[];
  cards: IntakeCard[];
  updatedAt: string;
}

export interface IntakeListParams {
  limit: number;
  offset: number;
  status?: IntakeBatchStatus | "all" | "pending" | "unprinted";
  sortKey?: string;
  sortDir?: "asc" | "desc";
  columnFilters?: Record<string, string[]>;
  personFilterMode?: "individual";
}

/** Read-only interpretation of batchNo; never a source for intakeDate or renumbering. */
export interface IntakeBatchNumberInfo {
  status: "parsed" | "unparseable" | "missing";
  iacuc: string | null;
  approvalDate: string | null;
  sequence: string | null;
}

/** Display/action summary; never submit this object as a complete editable batch. */
export type IntakeBatchListItem = Pick<
  IntakeBatch,
  | "id"
  | "intakePurpose"
  | "quarantineStatus"
  | "quarantineBatches"
  | "purchaseOrderNo"
  | "orderNo"
  | "batchNo"
  | "iacuc"
  | "supplier"
  | "species"
  | "strainRaw"
  | "strainStandard"
  | "sex"
  | "quantity"
  | "roomName"
  | "intakeDate"
  | "pi"
  | "owner"
  | "status"
  | "notes"
  | "finalCardCount"
  | "receivedQuantity"
  | "remainingQuantity"
  | "confirmedCardCount"
  | "remainingCardCount"
  | "updatedAt"
> & { batchNumberInfo?: IntakeBatchNumberInfo; suggestedAnimalsPerCage?: number };

/** Version-checked read-only print data, never a complete editable batch. */
export type IntakePrintBatch = Readonly<
  Pick<
    IntakeBatch,
    | "id"
    | "updatedAt"
    | "intakePurpose"
    | "status"
    | "finalCardCount"
    | "pi"
    | "owner"
    | "batchNo"
    | "iacuc"
    | "supplier"
    | "strainStandard"
    | "strainRaw"
    | "specification"
    | "intakeDate"
    | "endDate"
    | "roomName"
    | "quantity"
  >
> & { readonly cards: ReadonlyArray<Readonly<Pick<IntakeCard, "id" | "qrId" | "suggestedQuantity">>> };

export interface IntakeSummaryExportParams {
  startDate: string;
  endDate: string;
}

export type IntakeStatisticsBatch = Pick<IntakeBatch, "id" | "batchNo" | "intakeDate" | "roomName" | "quantity"> & {
  intakePurpose: IntakePurpose;
  finalCardCount: number | null;
  reporting: { iacuc: string; pi: string; strain: string; issue?: string };
};

export interface IntakeWriteResponse {
  item: IntakeBatch;
  placementTasks?: Record<string, unknown>[];
  auditLogs?: Record<string, unknown>[];
}

export type IntakeDuplicateMatchedField = "purchaseOrderNo" | "orderNo" | "batchNo";

export interface IntakeDuplicateItem {
  id: string;
  purchaseOrderNo: string;
  orderNo?: string;
  batchNo: string;
  intakeDate: string;
  pi: string;
  owner: string;
  status: IntakeBatchStatus;
  matchedFields: IntakeDuplicateMatchedField[];
}

export interface IntakeDuplicateDetails {
  items: IntakeDuplicateItem[];
  total: number;
  confirmationToken: string;
  review?: IntakeReviewPreview;
}

export interface IntakeReviewCalculation {
  basis: "fixed_days" | "calendar_months" | "date_range";
  periodSource?: "saved" | "incoming";
  startDate: string;
  endDate: string;
  days: number;
  months?: number;
}

export type IntakeReviewResolution = "saved" | "incoming";
export type IntakeReviewResolutions = Record<string, IntakeReviewResolution>;

export interface IntakeRecognitionMergeCandidate {
  item: IntakeBatch;
  matchedFields: IntakeDuplicateMatchedField[];
  classification: "same_pair" | "batch_only" | "purchase_only" | "order_only" | "association_conflict";
  canMerge: boolean;
  reason: string;
  mergedItem: IntakeBatch | null;
  changes: Array<{
    field: string;
    before: unknown;
    incoming: unknown;
    after: unknown;
    source: "image" | "text" | "saved";
    calculation?: IntakeReviewCalculation;
  }>;
  confirmationToken: string;
}

export interface IntakeRecognitionMergePreview {
  items: IntakeRecognitionMergeCandidate[];
  total: number;
}

export type IntakeReviewOutcome = "unmatched" | "registered" | "supplement" | "conflict" | "related" | "insufficient";

export interface IntakeReviewCandidate extends IntakeRecognitionMergeCandidate {
  reviewStatus: Exclude<IntakeReviewOutcome, "unmatched">;
  mergeStrategy?: "saved_image_first" | "incoming_image_first";
  resolutionFields?: string[];
  resolutions?: IntakeReviewResolutions;
  canAcknowledge: boolean;
  comparisons: Array<{
    field: string;
    before: unknown;
    incoming: unknown;
    status: "same" | "different" | "missing" | "supplement" | "unknown" | "calculated" | "retained";
    calculation?: IntakeReviewCalculation;
    placeholder?: { before: boolean; incoming: boolean };
  }>;
}

export interface IntakeReviewPreview {
  reviewVersion: 2;
  outcome: IntakeReviewOutcome;
  sourceIssues: Array<{ field: string; message: string }>;
  incoming: Partial<IntakeBatch>;
  items: IntakeReviewCandidate[];
  total: number;
}

export interface IntakeSaveRequest {
  item: IntakeBatch;
  exists: boolean;
  /** New interactive saves always request the server-side duplicate check. */
  checkDuplicates?: boolean;
  reviewVersion?: 2;
  /** Server token bound to this draft and the complete duplicate match set. */
  duplicateConfirmation?: string;
  /** New local images, persisted alongside the successful batch transaction only. */
  recognitionImages?: IntakeRecognitionImageInput[];
  recognitionMerge?: {
    reviewVersion?: 2;
    incoming: Partial<IntakeBatch>;
    confirmationToken: string;
    resolutions?: IntakeReviewResolutions;
  };
}

/** Read-only public projection; never expose the complete intake batch or account data. */
export interface CageCardDetails {
  qrId: string;
  batchNo: string | null;
  cageCode: string | null;
  roomName: string | null;
  rackName: string | null;
  slotCode: string | null;
  iacuc: string | null;
  project: string | null;
  pi: string | null;
  owner: string | null;
  species: string | null;
  speciesLabel: string | null;
  strainStandard: string | null;
  animalCount: string | number | null;
  sex: string | null;
  birthDate: string | null;
  age: string | null;
  startDate: string | null;
  actualMoveInDate: string | null;
  endDate: string | null;
  statusLabel: string | null;
}

export interface PublicCageCardResponse {
  item: CageCardDetails;
}
