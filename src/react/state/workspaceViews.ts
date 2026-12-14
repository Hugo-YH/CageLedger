import {
  DEFAULT_SYSTEM_FEATURE_FLAGS,
  type SystemFeatureKey,
  type SystemFeatures,
} from "../../contracts/systemFeatures";
import type { SessionUser } from "../../contracts/session";

export const WORKSPACE_VIEW_MODULES = {
  dashboard: null,
  "reception-list": "reception",
  "intake-entry": "intake",
  "intake-batches": "intake",
  "cage-card-scanner": "intake",
  "quarantine-batches": "quarantine",
  "quarantine-parasite": "quarantine",
  "quarantine-elisa": "quarantine",
  "quarantine-pcr": "quarantine",
  "quarantine-reports": "quarantine",
  cages: "cages",
  "animal-inspection-entry": "animal",
  "animal-inspection-findings": "animal",
  "animal-inspection-records": "animal",
  "animal-inspection-standards": "animal",
  "technical-service-entry": "technical-services",
  "technical-service-saved": "technical-services",
  "technical-service-settlement": "settlement",
  "billing-cage-map": "billing",
  "billing-quantity-entry": "billing",
  "billing-quantity-saved": "billing",
  "billing-husbandry": "billing",
  "billing-settlement": "settlement",
  "billing-monthly-summary": "settlement",
  "workflow-center": "settlement",
  feedback: null,
  researchers: null,
  "principal-identities": null,
  rooms: null,
  data: null,
  "historical-ledger-import": null,
  "data-quality": null,
  "system-features": null,
  "assistant-settings": null,
  system: null,
  users: null,
  logs: null,
} as const satisfies Record<string, SystemFeatureKey | null>;

export type WorkspaceView = keyof typeof WORKSPACE_VIEW_MODULES;

const ADMIN_SETTINGS_VIEWS = new Set<WorkspaceView>([
  "principal-identities",
  "users",
  "data",
  "historical-ledger-import",
  "data-quality",
  "system-features",
  "assistant-settings",
]);

export function isWorkspaceView(value: string): value is WorkspaceView {
  return Object.hasOwn(WORKSPACE_VIEW_MODULES, value);
}

export function isViewVisible(view: WorkspaceView, enabled: SystemFeatures["enabled"]) {
  const module = WORKSPACE_VIEW_MODULES[view];
  return module === null || enabled[module];
}

export function canOpenWorkspaceView(view: WorkspaceView, user: Pick<SessionUser, "role" | "billingLockAllowed">) {
  if (user.role === "admin") return true;
  if (view === "billing-monthly-summary") return Boolean(user.billingLockAllowed);
  return !ADMIN_SETTINGS_VIEWS.has(view);
}

export const DEFAULT_FEATURE_VISIBILITY = DEFAULT_SYSTEM_FEATURE_FLAGS;
