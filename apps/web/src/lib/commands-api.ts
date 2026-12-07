import type { MessageBlock } from "@empulz/shared";
import { apiClient } from "./api-client";

export interface SlashCommandItemDto {
  id?: string;
  command: string;
  description: string;
  usageHint: string | null;
  webhookUrl?: string;
  isActive?: boolean;
  isBuiltin: boolean;
}

export interface ListCommandsResponseDto {
  builtins: SlashCommandItemDto[];
  custom: SlashCommandItemDto[];
}

export interface ExecuteCommandResponseDto {
  responseType: "in_channel" | "ephemeral";
  text: string;
  blocks?: MessageBlock[] | null;
  messageId?: string;
}

export const commandKeys = {
  list: (workspaceId: string) => ["workspace", workspaceId, "commands"] as const,
};

export async function listWorkspaceCommands(workspaceId: string): Promise<ListCommandsResponseDto> {
  return apiClient<ListCommandsResponseDto>(`/workspaces/${workspaceId}/commands`);
}

export async function executeSlashCommand(
  workspaceId: string,
  input: { channelId: string; command: string; text: string },
): Promise<ExecuteCommandResponseDto> {
  return apiClient<ExecuteCommandResponseDto>(`/workspaces/${workspaceId}/commands/execute`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function createCustomSlashCommand(
  workspaceId: string,
  input: {
    command: string;
    description: string;
    usageHint?: string | null;
    webhookUrl: string;
    signingSecret?: string;
    isActive?: boolean;
  },
): Promise<{ command: SlashCommandItemDto; signingSecret: string }> {
  return apiClient(`/workspaces/${workspaceId}/commands/custom`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function deleteCustomSlashCommand(workspaceId: string, id: string): Promise<void> {
  await apiClient<{ ok: boolean }>(`/workspaces/${workspaceId}/commands/custom/${id}`, {
    method: "DELETE",
  });
}

export async function dispatchInteractiveAction(
  workspaceId: string,
  input: {
    actionId: string;
    value?: string;
    messageId: string;
    channelId: string;
  },
): Promise<{ ok: boolean; actionId: string; value: string | null }> {
  return apiClient(`/workspaces/${workspaceId}/interactive`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}
