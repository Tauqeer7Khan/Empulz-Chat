import type {
  CalendarEventDto,
  UpdateCalendarPreferencesInput,
  UserCalendarConnectionStatusDto,
} from "@empulz/shared";
import { apiClient } from "./api-client";

export async function getCalendarStatus(): Promise<UserCalendarConnectionStatusDto> {
  return apiClient<UserCalendarConnectionStatusDto>("/integrations/google/status");
}

export async function getGoogleAuthUrl(workspaceId?: string): Promise<string> {
  const qs = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
  const data = await apiClient<{ authUrl: string }>(`/integrations/google/auth-url${qs}`);
  return data.authUrl;
}

export async function updateCalendarPreferences(
  preferences: UpdateCalendarPreferencesInput,
): Promise<UserCalendarConnectionStatusDto> {
  return apiClient<UserCalendarConnectionStatusDto>("/integrations/google/preferences", {
    method: "PATCH",
    body: JSON.stringify(preferences),
  });
}

export async function disconnectCalendar(): Promise<void> {
  await apiClient<{ ok: boolean }>("/integrations/google/disconnect", {
    method: "DELETE",
  });
}

export async function triggerCalendarSync(): Promise<{
  ok: boolean;
  syncedEventsCount: number;
  lastSyncedAt: string;
}> {
  return apiClient<{ ok: boolean; syncedEventsCount: number; lastSyncedAt: string }>(
    "/integrations/google/sync",
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}

export async function getUpcomingEvents(): Promise<CalendarEventDto[]> {
  const data = await apiClient<{ events: CalendarEventDto[] }>("/integrations/google/events");
  return data.events;
}
