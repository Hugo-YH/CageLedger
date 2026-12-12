import type { AssistantAccessResponse } from "./assistantSettings";
import type { SystemFeatures } from "./systemFeatures";

export type UserRole = "admin" | "room_admin";

export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
  phone: string;
  role: UserRole;
  roomIds: string[];
  billingLockAllowed?: boolean;
  active: boolean;
  updatedAt: string;
}

export interface SessionResponse {
  user: SessionUser | null;
  features?: SystemFeatures;
  assistantAccess?: AssistantAccessResponse | null;
}
