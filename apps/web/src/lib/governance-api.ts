import { apiClient } from "./api-client";

export interface DomainRuleDto {
  id: string;
  workspaceId: string;
  domain: string;
  autoJoinEnabled: boolean;
  defaultRoleId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AllowlistEntryDto {
  id: string;
  workspaceId: string;
  domainOrEmail: string;
  createdBy: string;
  createdAt: string;
}

export interface OnboardingStepDto {
  id: string;
  stepKey: string;
  title: string;
  description: string;
  targetUrl: string | null;
  sortOrder: number;
  isRequired: boolean;
  completed: boolean;
  completedAt: string | null;
}

export interface OnboardingStatusDto {
  steps: OnboardingStepDto[];
  completedCount: number;
  totalCount: number;
  isComplete: boolean;
}

export const governanceKeys = {
  domainRules: (workspaceId: string) => ["workspace", workspaceId, "domain-rules"] as const,
  allowlist: (workspaceId: string) => ["workspace", workspaceId, "allowlist"] as const,
  onboarding: (workspaceId: string) => ["workspace", workspaceId, "onboarding"] as const,
};

export async function listDomainRules(workspaceId: string): Promise<DomainRuleDto[]> {
  const res = await apiClient<{ items: DomainRuleDto[] }>(
    `/workspaces/${workspaceId}/governance/domain-rules`,
  );
  return res.items ?? [];
}

export async function upsertDomainRule(
  workspaceId: string,
  input: { domain: string; autoJoinEnabled: boolean; defaultRoleId: string | null },
): Promise<DomainRuleDto> {
  const res = await apiClient<{ rule: DomainRuleDto }>(
    `/workspaces/${workspaceId}/governance/domain-rules`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return res.rule;
}

export async function deleteDomainRule(workspaceId: string, ruleId: string): Promise<void> {
  await apiClient<{ ok: boolean }>(`/workspaces/${workspaceId}/governance/domain-rules/${ruleId}`, {
    method: "DELETE",
  });
}

export async function listAllowlistEntries(workspaceId: string): Promise<AllowlistEntryDto[]> {
  const res = await apiClient<{ items: AllowlistEntryDto[] }>(
    `/workspaces/${workspaceId}/governance/allowlist`,
  );
  return res.items ?? [];
}

export async function addAllowlistEntry(
  workspaceId: string,
  domainOrEmail: string,
): Promise<AllowlistEntryDto> {
  const res = await apiClient<{ entry: AllowlistEntryDto }>(
    `/workspaces/${workspaceId}/governance/allowlist`,
    {
      method: "POST",
      body: JSON.stringify({ domainOrEmail }),
    },
  );
  return res.entry;
}

export async function deleteAllowlistEntry(workspaceId: string, entryId: string): Promise<void> {
  await apiClient<{ ok: boolean }>(`/workspaces/${workspaceId}/governance/allowlist/${entryId}`, {
    method: "DELETE",
  });
}

export async function setMemberGuestExpiry(
  workspaceId: string,
  memberId: string,
  guestExpiresAt: string | null,
): Promise<{ userId: string; isGuest: boolean; guestExpiresAt: string | null }> {
  const res = await apiClient<{
    member: { userId: string; isGuest: boolean; guestExpiresAt: string | null };
  }>(`/workspaces/${workspaceId}/members/${memberId}/guest-expiry`, {
    method: "PATCH",
    body: JSON.stringify({ guestExpiresAt }),
  });
  return res.member;
}

export async function getOnboardingStatus(workspaceId: string): Promise<OnboardingStatusDto> {
  return apiClient<OnboardingStatusDto>(`/workspaces/${workspaceId}/onboarding`);
}

export async function completeOnboardingStep(
  workspaceId: string,
  stepKey: string,
): Promise<{ ok: boolean; stepKey: string; completedAt: string }> {
  return apiClient<{ ok: boolean; stepKey: string; completedAt: string }>(
    `/workspaces/${workspaceId}/onboarding/complete-step`,
    {
      method: "POST",
      body: JSON.stringify({ stepKey }),
    },
  );
}
