export type AssistantAccessMode = "all_users" | "selected_users" | "all_admins" | "selected_admins";

export interface AssistantAccessResponse {
  canUse: boolean;
  dataScope: "all" | "authorized";
}

export interface AssistantSettingsValues {
  enabled: boolean;
  accessMode: AssistantAccessMode;
  allowedUserIds: string[];
  allowAllData: boolean;
}

export interface AssistantSettings extends AssistantSettingsValues {
  updatedAt: string | null;
}

export interface AssistantSettingsResponse {
  item: AssistantSettings;
  canUse: boolean;
  model: { configured: boolean; name: string };
}

export interface SaveAssistantSettings extends AssistantSettingsValues {
  expectedUpdatedAt: string | null;
}
