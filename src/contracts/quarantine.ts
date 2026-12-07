import type { IntakeBatchListItem } from "./intake";

export type QuarantineMethod = "parasite" | "elisa_mouse" | "elisa_rat" | "pcr";
export type QuarantineResult = "negative" | "positive" | "suspect" | "not_tested" | "";
export type QuarantineReceiptDateSource = "actual" | "original" | "missing";
export type QuarantineIntakeSource = IntakeBatchListItem & {
  receiptDate?: string;
  receiptDateSource?: QuarantineReceiptDateSource;
};
export interface QuarantineSource {
  id: string;
  intakeId: string;
  supplier: string;
  pi: string;
  owner: string;
  iacuc: string;
  species: string;
  intakeDate: string;
  receiptDateSource?: QuarantineReceiptDateSource;
  batchNo: string;
  notes: string;
  manual?: boolean;
  strainRaw?: string;
  strainStandard?: string;
  sex?: string;
  quantity?: string | number | null;
}
export interface QuarantineBatch {
  id: string;
  batchNo?: string;
  businessDate?: string;
  name: string;
  sources: QuarantineSource[];
  notes: string;
  conclusion: string;
  handling: string;
  updatedAt: string;
  status?: string;
  recordCount?: number;
  issuedCount?: number;
  methods?: QuarantineMethod[];
  completedAt?: string;
  completedBy?: { id: string; name: string };
  completionReportIds?: string[];
}
export interface QuarantineSample {
  id: string;
  number: string;
  material: string;
  specimenState?: string;
  poolCount: number;
  portionCount: number;
  sourceIds: string[];
}
export interface QuarantineProject {
  id: string;
  name: string;
  kit: string;
  lot: string;
  sampleIds: string[];
  results: Record<string, QuarantineResult>;
  wells: Record<string, string>;
  nc: QuarantineResult;
  pc: QuarantineResult;
}
export interface QuarantineTest {
  reportFormVersion?: number;
  reportMaterial?: string;
  reportSpecimenState?: string;
  id: string;
  batchId: string;
  method: QuarantineMethod;
  samplingDate: string;
  testDate: string;
  conclusion: string;
  notes: string;
  samples: QuarantineSample[];
  projects: QuarantineProject[];
  state: "draft" | "issued";
  updatedAt: string;
  retestOf: string;
  correctionOf: string;
}
export interface QuarantineAttachment {
  id: string;
  testId: string;
  name: string;
  sampleId: string;
  projectId: string;
  projectIds?: string[];
  caption?: string;
  position?: number;
  uploadedAt?: string;
  removed?: boolean;
  category: string;
  mime: string;
  uploadedBy: { id: string; name: string };
  updatedAt: string;
}
export interface QuarantineReport {
  id: string;
  testId: string;
  number: string;
  version: number;
  updatedAt: string;
  issuedBy: { id: string; name: string };
  templateVersion: string;
  mime?: "application/pdf" | "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
}
export type QuarantineTestSummary = Omit<QuarantineTest, "samples" | "projects">;
export interface QuarantineReportSummary extends QuarantineReport {
  method: QuarantineMethod;
}
export interface QuarantineOverview {
  completionReasons: string[];
  item: QuarantineBatch;
  tests: QuarantineTestSummary[];
  reports: QuarantineReportSummary[];
}
export interface QuarantineTestDetail {
  item: QuarantineTest;
  batch?: QuarantineBatch;
  attachments: QuarantineAttachment[];
  reports: QuarantineReportSummary[];
}
export interface QuarantineDetail {
  completionReasons: string[];
  item: QuarantineBatch;
  tests: QuarantineTest[];
  attachments: QuarantineAttachment[];
  reports: QuarantineReport[];
}
export interface QuarantinePage<T> {
  items: T[];
  page: { total: number; offset: number; limit: number; hasMore: boolean };
}
export interface SupplierHistorySummary {
  supplier: string;
  method: QuarantineMethod;
  retest: boolean;
  intakeCount: number;
  batchCount: number;
  poolCount: number;
  portionCount: number;
  confirmed: number;
  pending: number;
  resolved: number;
  normal: number;
  incomplete: number;
}
export interface SupplierHistoryDetail {
  batchId: string;
  batchName: string;
  testId: string;
  testDate: string;
  status: string;
  sharedPools: boolean;
}
export interface SupplierHistory extends SupplierHistorySummary {
  details: SupplierHistoryDetail[];
}

export interface QuarantineRecordRow {
  id: string;
  testId: string;
  batchId: string;
  batchName: string;
  method: QuarantineMethod;
  testDate: string | null;
  samplingDate: string | null;
  state: "draft" | "issued";
  sampleCount: number;
  projectCount: number;
  abnormalCount: number;
  suppliers: string[];
  updatedAt: string;
  retestOf: string | null;
  correctionOf: string | null;
  number?: string;
  version?: number;
  issuedBy?: { id: string; name: string };
  templateVersion?: string;
}
export interface QuarantineWorklist extends QuarantinePage<QuarantineRecordRow> {
  summary: { total: number; draft: number; issued: number };
}
export interface QuarantineActivity {
  id: string;
  action: string;
  actor: string;
  at: string;
}
