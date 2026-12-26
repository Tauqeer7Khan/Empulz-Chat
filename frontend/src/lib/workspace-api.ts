import type {
  ChannelCategoryDto,
  CreateReminderInput,
  CreateRoleInput,
  CreateRoleRequestInput,
  CreateWebhookInput,
  GitHubIntegrationStatusDto,
  GitHubRepoFeedResponseDto,
  GitHubRepoFeedSyncInput,
  GoogleCalendarIntegrationStatusDto,
  GoogleDriveIntegrationStatusDto,
  MessageReminderDto,
  ReviewRoleRequestInput,
  RoleDto,
  RoleRequestDto,
  SavedMessageDto,
  UpdateMemberStatusInput,
  UpdateWebhookInput,
  WebhookDto,
  WorkspaceRole,
  WorkspaceTeam,
} from "@empulz/shared";
import { apiClient } from "./api-client";
import { clearWorkspaceMessageCaches } from "./message-cache";
import { rememberAvatars } from "../stores/avatars";
import { queryClient } from "./query-client";

export interface WorkspaceDto {
  id: string;
  slug: string;
  name: string;
  role: WorkspaceRole;
  createdAt: string;
}

export interface WorkspaceMemberCustomRoleDto {
  id: string;
  name: string;
  color: string;
}

export interface WorkspaceMemberDto {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  role: WorkspaceRole;
  team?: WorkspaceTeam | null;
  isGuest?: boolean;
  guestExpiresAt?: string | null;
  timeoutUntil?: string | null;
  timeoutReason?: string | null;
  joinedAt: string;
  email?: string;
  customRoles?: WorkspaceMemberCustomRoleDto[];
  customStatusText?: string | null;
  customStatusEmoji?: string | null;
  customStatusExpiresAt?: string | null;
}

export interface WorkspaceInviteDto {
  id: string;
  email?: string | null;
  role?: string;
  createdBy: string;
  expiresAt: string;
  maxUses: number | null;
  useCount: number;
  acceptedAt?: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface EmailInviteResponseDto {
  ok: boolean;
  invite: {
    id: string;
    email: string;
    role: "admin" | "member";
    expiresAt: string;
  };
}

export interface InspectInviteDto {
  workspace: {
    id: string;
    name: string;
    slug: string;
  };
  inviter: {
    displayName: string;
  };
  role: string;
  email: string | null;
}

export interface AcceptInviteResponseDto {
  ok: boolean;
  workspaceId: string;
  workspaceSlug: string;
}

export interface CreatedInviteDto {
  id: string;
  token: string;
  expiresAt: string;
  maxUses: number | null;
  createdAt: string;
}

export interface PublicOrPrivateChannelDto {
  id: string;
  workspaceId: string;
  type: "public" | "private";
  name: string;
  topic: string | null;
  description?: string | null;
  categoryId?: string | null;
  isAnnouncement?: boolean;
  isDefault?: boolean;
  isListed?: boolean;
  slowModeSeconds?: number;
  isFrozen?: boolean;
  position?: number;
  createdBy: string;
  archivedAt: string | null;
  archivedBy?: string | null;
  createdAt: string;
  isMember: boolean;
  lastMessageId?: string | null;
  lastMessageAt?: string | null;
  lastReadMessageId?: string | null;
  hasUnread?: boolean;
  mentionCount?: number;
}

export interface GroupDmMemberDto {
  id: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface DmChannelDto {
  id: string;
  workspaceId: string;
  type: "dm";
  isGroupDm?: boolean;
  dmHash?: string | null;
  createdAt: string;
  isMember: true;
  otherUser?: {
    id: string;
    displayName: string;
  } | null;
  members?: GroupDmMemberDto[];
  archivedAt?: string | null;
  name?: string | null;
  topic?: null;
  lastMessageId?: string | null;
  lastMessageAt?: string | null;
  lastReadMessageId?: string | null;
  hasUnread?: boolean;
  mentionCount?: number;
}

export type ChannelDto = PublicOrPrivateChannelDto | DmChannelDto;

export interface ChannelMemberDto {
  userId: string;
  displayName: string;
  email?: string;
  role: WorkspaceRole;
  team?: WorkspaceTeam | null;
  isGuest?: boolean;
  guestExpiresAt?: string | null;
  timeoutUntil?: string | null;
  timeoutReason?: string | null;
  joinedAt: string;
  customStatusText?: string | null;
  customStatusEmoji?: string | null;
  customStatusExpiresAt?: string | null;
}

export const LAST_WORKSPACE_KEY = "empulz.lastWorkspaceId";

export function getLastWorkspaceId(): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(LAST_WORKSPACE_KEY) : null;
  } catch {
    return null;
  }
}

export function setLastWorkspaceId(workspaceId: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LAST_WORKSPACE_KEY, workspaceId);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

export function clearLastWorkspaceId(): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(LAST_WORKSPACE_KEY);
    }
  } catch {
    // Ignore
  }
}

export function clearWorkspaceCache(workspaceId: string): void {
  queryClient.removeQueries({ queryKey: ["workspace", workspaceId] });
  clearWorkspaceMessageCaches(queryClient, workspaceId);
}

/**
 * Builds an invite URL placing the raw token ONLY in the URL fragment (#t=...),
 * never in path or query string, so the token is not sent to servers or Referer headers.
 */
export function buildInviteUrl(token: string, origin?: string): string {
  const baseOrigin = origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  return `${baseOrigin}/invite#t=${encodeURIComponent(token)}`;
}

/**
 * Extracts an invite token from a `#t=<token>` fragment, full invite URL, or raw token string.
 */
export function extractInviteTokenFromHash(hash: string): string | null {
  if (!hash) return null;
  const cleaned = hash.startsWith("#") ? hash.slice(1) : hash;
  const params = new URLSearchParams(cleaned);
  const t = params.get("t");
  return t && t.trim().length > 0 ? t.trim() : null;
}

export function extractInviteTokenFromInput(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Handle full URL or fragment string
  const hashIndex = trimmed.indexOf("#");
  if (hashIndex !== -1) {
    const fragment = trimmed.slice(hashIndex);
    const fromHash = extractInviteTokenFromHash(fragment);
    if (fromHash) return fromHash;
  }

  // Fallback: if someone typed t=<token> without '#'
  if (trimmed.startsWith("t=")) {
    const fromParams = extractInviteTokenFromHash(trimmed);
    if (fromParams) return fromParams;
  }

  // Raw token string (disallow spaces)
  if (!/\s/.test(trimmed) && !trimmed.includes("/")) {
    return trimmed;
  }

  return null;
}

// Query Key Builders (strictly scoped by workspaceId)
export const workspaceKeys = {
  all: ["workspaces"] as const,
  detail: (workspaceId: string) => ["workspace", workspaceId] as const,
  channels: (workspaceId: string) => ["workspace", workspaceId, "channels"] as const,
  categories: (workspaceId: string) => ["workspace", workspaceId, "categories"] as const,
  roles: (workspaceId: string) => ["workspace", workspaceId, "roles"] as const,
  roleRequests: (workspaceId: string) => ["workspace", workspaceId, "role-requests"] as const,
  savedMessages: (workspaceId: string) => ["workspace", workspaceId, "saved-messages"] as const,
  reminders: (workspaceId: string) => ["workspace", workspaceId, "reminders"] as const,
  webhooks: (workspaceId: string) => ["workspace", workspaceId, "webhooks"] as const,
  members: (workspaceId: string) => ["workspace", workspaceId, "members"] as const,
  presence: (workspaceId: string) => ["workspace", workspaceId, "presence"] as const,
  invites: (workspaceId: string) => ["workspace", workspaceId, "invites"] as const,
  channelDetail: (workspaceId: string, channelId: string) =>
    ["workspace", workspaceId, "channel", channelId] as const,
  channelMembers: (workspaceId: string, channelId: string) =>
    ["workspace", workspaceId, "channel", channelId, "members"] as const,
  channelNotificationPreference: (workspaceId: string, channelId: string) =>
    ["workspace", workspaceId, "channel", channelId, "notification-preference"] as const,
  dndSchedule: (workspaceId: string) => ["workspace", workspaceId, "dnd-schedule"] as const,
  githubStatus: (workspaceId: string) =>
    ["workspace", workspaceId, "integrations", "github", "status"] as const,
  googleCalendarStatus: (workspaceId: string) =>
    ["workspace", workspaceId, "integrations", "google", "status"] as const,
  googleDriveStatus: (workspaceId: string) =>
    ["workspace", workspaceId, "integrations", "gdrive", "status"] as const,
};

// API Calls
export async function listWorkspaces(): Promise<WorkspaceDto[]> {
  const data = await apiClient<{ workspaces: WorkspaceDto[] }>("/workspaces");
  return data.workspaces;
}

export async function createWorkspace(name: string): Promise<WorkspaceDto> {
  const data = await apiClient<{ workspace: WorkspaceDto }>("/workspaces", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  return data.workspace;
}

export async function listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMemberDto[]> {
  const data = await apiClient<{ members: WorkspaceMemberDto[] }>(
    `/workspaces/${workspaceId}/members`,
  );
  rememberAvatars(data.members);
  return data.members;
}

export async function updateWorkspaceMemberRole(
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
): Promise<void> {
  await apiClient<{ status: string }>(`/workspaces/${workspaceId}/members/${userId}`, {
    method: "PATCH",
    body: JSON.stringify({ role }),
  });
}

export async function removeWorkspaceMember(workspaceId: string, userId: string): Promise<void> {
  await apiClient<{ status: string }>(`/workspaces/${workspaceId}/members/${userId}`, {
    method: "DELETE",
  });
}

export async function timeoutWorkspaceMember(
  workspaceId: string,
  memberId: string,
  input: { durationSeconds: number | null; reason?: string },
): Promise<{
  ok: boolean;
  actionId: string;
  member: { userId: string; timeoutUntil: string | null; timeoutReason: string | null };
}> {
  return apiClient(`/workspaces/${workspaceId}/members/${memberId}/timeout`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function listWorkspaceInvites(workspaceId: string): Promise<WorkspaceInviteDto[]> {
  const data = await apiClient<{ invites: WorkspaceInviteDto[] }>(
    `/workspaces/${workspaceId}/invites`,
  );
  return data.invites;
}

export async function createWorkspaceInvite(
  workspaceId: string,
  input: { maxUses?: number | null; expiresInHours?: number },
): Promise<CreatedInviteDto> {
  const data = await apiClient<{ invite: CreatedInviteDto }>(`/workspaces/${workspaceId}/invites`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.invite;
}

export async function revokeWorkspaceInvite(workspaceId: string, inviteId: string): Promise<void> {
  await apiClient<{ status: string }>(`/workspaces/${workspaceId}/invites/${inviteId}`, {
    method: "DELETE",
  });
}

export async function redeemInviteToken(
  token: string,
): Promise<{ status: string; workspaceId: string }> {
  return apiClient<{ status: string; workspaceId: string }>("/invites/redeem", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export async function sendWorkspaceEmailInvite(
  workspaceId: string,
  input: { email: string; role: "admin" | "member" },
): Promise<EmailInviteResponseDto> {
  return apiClient<EmailInviteResponseDto>(`/workspaces/${workspaceId}/invites`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function inspectInviteToken(token: string): Promise<InspectInviteDto> {
  return apiClient<InspectInviteDto>(`/invites/${encodeURIComponent(token)}`, {
    method: "GET",
  });
}

export async function acceptInviteToken(token: string): Promise<AcceptInviteResponseDto> {
  return apiClient<AcceptInviteResponseDto>(`/invites/${encodeURIComponent(token)}/accept`, {
    method: "POST",
  });
}

export async function listChannels(workspaceId: string): Promise<ChannelDto[]> {
  const data = await apiClient<{ channels: ChannelDto[] }>(`/workspaces/${workspaceId}/channels`);
  return data.channels;
}

export async function getChannel(workspaceId: string, channelId: string): Promise<ChannelDto> {
  const data = await apiClient<{ channel: ChannelDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}`,
  );
  return data.channel;
}

export async function createChannel(
  workspaceId: string,
  input: {
    name: string;
    type: "public" | "private";
    topic?: string | null;
    categoryId?: string | null;
    isAnnouncement?: boolean;
    isDefault?: boolean;
    isListed?: boolean;
    slowModeSeconds?: number;
    position?: number;
  },
): Promise<PublicOrPrivateChannelDto> {
  const data = await apiClient<{ channel: PublicOrPrivateChannelDto }>(
    `/workspaces/${workspaceId}/channels`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.channel;
}

export async function listChannelCategories(workspaceId: string): Promise<ChannelCategoryDto[]> {
  const data = await apiClient<{ categories?: ChannelCategoryDto[] }>(
    `/workspaces/${workspaceId}/channels`,
  );
  return data.categories ?? [];
}

export async function createChannelCategory(
  workspaceId: string,
  input: { name: string; position?: number; isCollapsedDefault?: boolean },
): Promise<ChannelCategoryDto> {
  const data = await apiClient<{ category: ChannelCategoryDto }>(
    `/workspaces/${workspaceId}/categories`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.category;
}

export async function listRoles(workspaceId: string): Promise<RoleDto[]> {
  const data = await apiClient<{ roles?: RoleDto[] }>(`/workspaces/${workspaceId}/roles`);
  return data.roles ?? [];
}

export async function createRole(workspaceId: string, input: CreateRoleInput): Promise<RoleDto> {
  const data = await apiClient<{ role: RoleDto }>(`/workspaces/${workspaceId}/roles`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.role;
}

export async function listRoleRequests(
  workspaceId: string,
  status?: "pending" | "approved" | "rejected",
): Promise<RoleRequestDto[]> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  const data = await apiClient<{ items?: RoleRequestDto[] }>(
    `/workspaces/${workspaceId}/role-requests${qs}`,
  );
  return data.items ?? [];
}

export async function createRoleRequest(
  workspaceId: string,
  input: CreateRoleRequestInput,
): Promise<RoleRequestDto> {
  const data = await apiClient<{ request: RoleRequestDto }>(
    `/workspaces/${workspaceId}/role-requests`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.request;
}

export async function reviewRoleRequest(
  workspaceId: string,
  requestId: string,
  input: ReviewRoleRequestInput,
): Promise<RoleRequestDto> {
  const data = await apiClient<{ request: RoleRequestDto }>(
    `/workspaces/${workspaceId}/role-requests/${requestId}/review`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.request;
}

export async function listSavedMessages(
  workspaceId: string,
  cursor?: string | null,
  limit = 20,
): Promise<{ items: SavedMessageDto[]; nextCursor: string | null }> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set("cursor", cursor);
  const data = await apiClient<{ items?: SavedMessageDto[]; nextCursor?: string | null }>(
    `/workspaces/${workspaceId}/saved-messages?${params.toString()}`,
  );
  return { items: data.items ?? [], nextCursor: data.nextCursor ?? null };
}

export async function saveMessage(
  workspaceId: string,
  messageId: string,
  note?: string | null,
): Promise<SavedMessageDto> {
  const data = await apiClient<{ savedMessage: SavedMessageDto }>(
    `/workspaces/${workspaceId}/messages/${messageId}/save`,
    {
      method: "POST",
      body: JSON.stringify(note !== undefined ? { note } : {}),
    },
  );
  return data.savedMessage;
}

export async function unsaveMessage(workspaceId: string, messageId: string): Promise<void> {
  await apiClient<void>(`/workspaces/${workspaceId}/messages/${messageId}/save`, {
    method: "DELETE",
  });
}

export async function scheduleReminder(
  workspaceId: string,
  messageId: string,
  input: CreateReminderInput,
): Promise<MessageReminderDto> {
  const data = await apiClient<{ reminder: MessageReminderDto }>(
    `/workspaces/${workspaceId}/messages/${messageId}/remind`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.reminder;
}

export async function listReminders(workspaceId: string): Promise<MessageReminderDto[]> {
  const data = await apiClient<{ items?: MessageReminderDto[] }>(
    `/workspaces/${workspaceId}/reminders`,
  );
  return data.items ?? [];
}

export async function cancelReminder(workspaceId: string, reminderId: string): Promise<void> {
  await apiClient<void>(`/workspaces/${workspaceId}/reminders/${reminderId}`, {
    method: "DELETE",
  });
}

export async function listWebhooks(workspaceId: string): Promise<WebhookDto[]> {
  const data = await apiClient<{ webhooks?: WebhookDto[] }>(`/workspaces/${workspaceId}/webhooks`);
  return data.webhooks ?? [];
}

export async function createWebhook(
  workspaceId: string,
  input: CreateWebhookInput,
): Promise<WebhookDto & { token: string; webhookUrl: string }> {
  const data = await apiClient<{
    webhook: WebhookDto & { token: string; webhookUrl: string };
  }>(`/workspaces/${workspaceId}/webhooks`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.webhook;
}

export async function updateWebhook(
  workspaceId: string,
  webhookId: string,
  input: UpdateWebhookInput,
): Promise<WebhookDto> {
  const data = await apiClient<{ webhook: WebhookDto }>(
    `/workspaces/${workspaceId}/webhooks/${webhookId}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return data.webhook;
}

export async function deleteWebhook(workspaceId: string, webhookId: string): Promise<void> {
  await apiClient<void>(`/workspaces/${workspaceId}/webhooks/${webhookId}`, {
    method: "DELETE",
  });
}

export async function joinChannel(workspaceId: string, channelId: string): Promise<void> {
  await apiClient<{ status: string }>(`/workspaces/${workspaceId}/channels/${channelId}/join`, {
    method: "POST",
  });
}

export async function leaveChannel(workspaceId: string, channelId: string): Promise<void> {
  await apiClient<{ status: string }>(`/workspaces/${workspaceId}/channels/${channelId}/leave`, {
    method: "POST",
  });
}

export async function updateChannel(
  workspaceId: string,
  channelId: string,
  input: { name?: string; topic?: string | null; description?: string | null },
): Promise<PublicOrPrivateChannelDto> {
  const data = await apiClient<{ channel: PublicOrPrivateChannelDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return data.channel;
}

export async function removeChannelMember(
  workspaceId: string,
  channelId: string,
  userId: string,
): Promise<void> {
  await apiClient<{ ok: boolean }>(
    `/workspaces/${workspaceId}/channels/${channelId}/members/${userId}`,
    {
      method: "DELETE",
    },
  );
}

export async function archiveChannel(workspaceId: string, channelId: string): Promise<void> {
  await apiClient<{ status: string }>(`/workspaces/${workspaceId}/channels/${channelId}/archive`, {
    method: "POST",
  });
}

export async function unarchiveChannel(workspaceId: string, channelId: string): Promise<void> {
  await apiClient<{ status: string }>(
    `/workspaces/${workspaceId}/channels/${channelId}/unarchive`,
    {
      method: "POST",
    },
  );
}

export async function listChannelMembers(
  workspaceId: string,
  channelId: string,
): Promise<ChannelMemberDto[]> {
  const data = await apiClient<{ members: ChannelMemberDto[] }>(
    `/workspaces/${workspaceId}/channels/${channelId}/members`,
  );
  return data.members;
}

export async function addChannelMember(
  workspaceId: string,
  channelId: string,
  userId: string,
): Promise<void> {
  await apiClient<{ status: string }>(`/workspaces/${workspaceId}/channels/${channelId}/members`, {
    method: "POST",
    body: JSON.stringify({ userId }),
  });
}

export async function createOrGetDm(workspaceId: string, userId: string): Promise<DmChannelDto> {
  const data = await apiClient<{ channel: DmChannelDto }>(`/workspaces/${workspaceId}/dms`, {
    method: "POST",
    body: JSON.stringify({ userId }),
  });
  return data.channel;
}

export async function getWorkspacePresence(workspaceId: string): Promise<string[]> {
  const data = await apiClient<{ online: string[] }>(`/workspaces/${workspaceId}/presence`);
  return data.online;
}

export type { GitHubIntegrationStatusDto };

export async function getGitHubStatus(workspaceId: string): Promise<GitHubIntegrationStatusDto> {
  return apiClient<GitHubIntegrationStatusDto>(
    `/workspaces/${workspaceId}/integrations/github/status`,
  );
}

export async function connectGitHub(workspaceId: string): Promise<{ authorizeUrl: string }> {
  return apiClient<{ authorizeUrl: string }>(
    `/workspaces/${workspaceId}/integrations/github/connect`,
    { method: "POST" },
  );
}

export async function disconnectGitHub(workspaceId: string): Promise<{ disconnected: boolean }> {
  return apiClient<{ disconnected: boolean }>(`/workspaces/${workspaceId}/integrations/github`, {
    method: "DELETE",
  });
}

export async function postGitHubRepoFeed(
  workspaceId: string,
  payload: GitHubRepoFeedSyncInput,
): Promise<GitHubRepoFeedResponseDto["data"]> {
  const res = await apiClient<GitHubRepoFeedResponseDto>(
    `/workspaces/${workspaceId}/integrations/github/feed`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return res.data;
}

export type { GoogleCalendarIntegrationStatusDto, GoogleDriveIntegrationStatusDto };

export async function getGoogleCalendarStatus(
  workspaceId: string,
): Promise<GoogleCalendarIntegrationStatusDto> {
  return apiClient<GoogleCalendarIntegrationStatusDto>(
    `/workspaces/${workspaceId}/integrations/google/status`,
  );
}

export async function getGoogleDriveStatus(
  workspaceId: string,
): Promise<GoogleDriveIntegrationStatusDto> {
  return apiClient<GoogleDriveIntegrationStatusDto>(
    `/workspaces/${workspaceId}/integrations/gdrive/status`,
  );
}

export async function connectGoogleCalendar(
  workspaceId: string,
): Promise<{ authorizeUrl: string }> {
  return apiClient<{ authorizeUrl: string }>(
    `/workspaces/${workspaceId}/integrations/google/connect`,
    { method: "POST" },
  );
}

export async function disconnectGoogleCalendar(
  workspaceId: string,
): Promise<{ disconnected: boolean }> {
  return apiClient<{ disconnected: boolean }>(`/workspaces/${workspaceId}/integrations/google`, {
    method: "DELETE",
  });
}

export interface MemberStatusDto {
  userId: string;
  customStatusText: string | null;
  customStatusEmoji: string | null;
  customStatusExpiresAt: string | null;
}

export async function updateCustomStatus(
  workspaceId: string,
  input: UpdateMemberStatusInput,
): Promise<MemberStatusDto> {
  const data = await apiClient<{ status: MemberStatusDto }>(
    `/workspaces/${workspaceId}/members/me/status`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return data.status;
}

export interface WorkspaceAuditLogDto {
  id: string;
  action: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorAvatarUrl: string | null;
  resourceType: string | null;
  resourceId: string | null;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  createdAt: string;
}

export interface WorkspaceAuditLogsPageDto {
  auditLogs: WorkspaceAuditLogDto[];
  nextCursor: string | null;
}

export async function listWorkspaceAuditLogs(
  workspaceId: string,
  params?: { limit?: number; before?: string; action?: string; actorId?: string },
): Promise<WorkspaceAuditLogsPageDto> {
  const qs = new URLSearchParams();
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.before) qs.set("before", params.before);
  if (params?.action) qs.set("action", params.action);
  if (params?.actorId) qs.set("actorId", params.actorId);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiClient<WorkspaceAuditLogsPageDto>(`/workspaces/${workspaceId}/audit-logs${suffix}`);
}

export async function createGroupDm(
  workspaceId: string,
  input: { memberIds: string[]; name?: string },
): Promise<DmChannelDto> {
  const data = await apiClient<{ channel: DmChannelDto }>(`/workspaces/${workspaceId}/group-dms`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.channel;
}

export async function addGroupDmMember(
  workspaceId: string,
  channelId: string,
  userId: string,
): Promise<{ channel: DmChannelDto; member: GroupDmMemberDto }> {
  return apiClient<{ channel: DmChannelDto; member: GroupDmMemberDto }>(
    `/workspaces/${workspaceId}/group-dms/${channelId}/members`,
    {
      method: "POST",
      body: JSON.stringify({ userId }),
    },
  );
}

export async function leaveGroupDm(workspaceId: string, channelId: string): Promise<void> {
  await apiClient<void>(`/workspaces/${workspaceId}/group-dms/${channelId}/leave`, {
    method: "DELETE",
  });
}

export async function updateGroupDmName(
  workspaceId: string,
  channelId: string,
  name: string,
): Promise<DmChannelDto> {
  const data = await apiClient<{ channel: DmChannelDto }>(
    `/workspaces/${workspaceId}/group-dms/${channelId}`,
    {
      method: "PATCH",
      body: JSON.stringify({ name }),
    },
  );
  return data.channel;
}

export type ChannelNotificationLevel = "all" | "mentions_only" | "nothing" | "muted";

export interface ChannelNotificationPreferenceDto {
  level: ChannelNotificationLevel;
  mutedUntil: string | null;
}

export async function getChannelNotificationPreference(
  workspaceId: string,
  channelId: string,
): Promise<ChannelNotificationPreferenceDto> {
  const data = await apiClient<{ preference: ChannelNotificationPreferenceDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/notification-preference`,
  );
  return data.preference;
}

export async function updateChannelNotificationPreference(
  workspaceId: string,
  channelId: string,
  input: { level: ChannelNotificationLevel; mutedUntil?: string | null },
): Promise<ChannelNotificationPreferenceDto> {
  const data = await apiClient<{ preference: ChannelNotificationPreferenceDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/notification-preference`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
  return data.preference;
}

export interface UserDndScheduleDto {
  startTime: string;
  endTime: string;
  timezone: string;
  isEnabled: boolean;
}

export async function getUserDndSchedule(workspaceId: string): Promise<UserDndScheduleDto> {
  const data = await apiClient<{ schedule: UserDndScheduleDto }>(
    `/workspaces/${workspaceId}/users/me/dnd-schedule`,
  );
  return data.schedule;
}

export async function updateUserDndSchedule(
  workspaceId: string,
  input: UserDndScheduleDto,
): Promise<UserDndScheduleDto> {
  const data = await apiClient<{ schedule: UserDndScheduleDto }>(
    `/workspaces/${workspaceId}/users/me/dnd-schedule`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
  return data.schedule;
}

export interface ChannelPermissionOverwriteDto {
  id: string;
  workspaceId: string;
  channelId: string | null;
  categoryId: string | null;
  targetType: "role" | "user";
  targetId: string;
  allowPermissions: string;
  denyPermissions: string;
  createdAt: string;
}

export async function listChannelPermissions(
  workspaceId: string,
  channelId: string,
): Promise<ChannelPermissionOverwriteDto[]> {
  const data = await apiClient<{ overwrites: ChannelPermissionOverwriteDto[] }>(
    `/workspaces/${workspaceId}/channels/${channelId}/permissions`,
  );
  return data.overwrites;
}

export async function upsertChannelPermissionOverwrite(
  workspaceId: string,
  channelId: string,
  input: {
    targetType: "role" | "user";
    targetId: string;
    categoryId?: string | null;
    allowPermissions: string;
    denyPermissions: string;
  },
): Promise<ChannelPermissionOverwriteDto> {
  const data = await apiClient<{ overwrite: ChannelPermissionOverwriteDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/permissions`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
  return data.overwrite;
}

export interface WorkspaceExportDto {
  id: string;
  workspaceId: string;
  requesterId: string;
  status: "pending" | "processing" | "completed" | "failed";
  storageKey: string | null;
  fileSizeBytes: number | null;
  errorMessage: string | null;
  downloadUrl: string | null;
  expiresAt: string;
  createdAt: string;
}

export async function deleteWorkspace(workspaceId: string, confirmation: string): Promise<void> {
  await apiClient<{ status: string }>(`/workspaces/${workspaceId}`, {
    method: "DELETE",
    body: JSON.stringify({ confirmation }),
  });
}

export async function requestWorkspaceExport(workspaceId: string): Promise<WorkspaceExportDto> {
  const data = await apiClient<{ export: WorkspaceExportDto }>(
    `/workspaces/${workspaceId}/export`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
  return data.export;
}

export async function getWorkspaceExportStatus(
  workspaceId: string,
): Promise<WorkspaceExportDto | null> {
  const data = await apiClient<{ export: WorkspaceExportDto | null }>(
    `/workspaces/${workspaceId}/export/status`,
  );
  return data.export;
}

export async function freezeChannel(
  workspaceId: string,
  channelId: string,
  frozen: boolean,
): Promise<{ id: string; workspaceId: string; isFrozen: boolean }> {
  const data = await apiClient<{ channel: { id: string; workspaceId: string; isFrozen: boolean } }>(
    `/workspaces/${workspaceId}/channels/${channelId}/freeze`,
    {
      method: "PATCH",
      body: JSON.stringify({ frozen }),
    },
  );
  return data.channel;
}

export async function redeemTeamCode(code: string): Promise<{
  workspaceId: string;
  welcomeChannelId: string | null;
  role: WorkspaceRole;
  team: WorkspaceTeam | null;
}> {
  return apiClient<{
    workspaceId: string;
    welcomeChannelId: string | null;
    role: WorkspaceRole;
    team: WorkspaceTeam | null;
  }>("/team-codes/redeem", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export async function updateWorkspaceMemberTeam(
  workspaceId: string,
  userId: string,
  team: WorkspaceTeam | null,
): Promise<{ userId: string; team: WorkspaceTeam | null }> {
  return apiClient<{ userId: string; team: WorkspaceTeam | null }>(
    `/workspaces/${workspaceId}/members/${userId}/team`,
    {
      method: "PATCH",
      body: JSON.stringify({ team }),
    },
  );
}
