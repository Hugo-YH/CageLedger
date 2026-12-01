export type AssistantAccessMode = "all_admins" | "selected_admins";

export interface AssistantSettingsValues {
  enabled: boolean;
  accessMode: AssistantAccessMode;
  allowedUserIds: string[];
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
