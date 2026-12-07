const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo";
const GOOGLE_CALENDAR_EVENTS_ENDPOINT =
  "https://www.googleapis.com/calendar/v3/calendars/primary/events";

const DEFAULT_REDIRECT_URI = "http://localhost:4000/api/v1/integrations/google/callback";

const CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
];

export interface GoogleCalendarEventItem {
  id: string;
  status?: string;
  eventType?: string;
  summary?: string;
  description?: string;
  location?: string;
  hangoutLink?: string;
  conferenceData?: {
    entryPoints?: Array<{
      entryPointType?: string;
      uri?: string;
    }>;
  };
  start?: {
    dateTime?: string;
    date?: string;
  };
  end?: {
    dateTime?: string;
    date?: string;
  };
  attendees?: Array<{
    email?: string;
    displayName?: string;
    responseStatus?: string;
    self?: boolean;
  }>;
}

export function getGoogleAuthUrl(
  state: string,
  options?: { clientId?: string; redirectUri?: string },
): string {
  const clientId = options?.clientId ?? process.env.GOOGLE_CLIENT_ID ?? "";
  const redirectUri =
    options?.redirectUri ?? process.env.GOOGLE_REDIRECT_URI ?? DEFAULT_REDIRECT_URI;

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: CALENDAR_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });

  return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
}

export async function exchangeCodeForTokens(
  code: string,
  options?: {
    clientId?: string;
    clientSecret?: string;
    redirectUri?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<{ accessToken: string; refreshToken?: string; expiresIn: number; email: string }> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const clientId = options?.clientId ?? process.env.GOOGLE_CLIENT_ID ?? "";
  const clientSecret = options?.clientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? "";
  const redirectUri =
    options?.redirectUri ?? process.env.GOOGLE_REDIRECT_URI ?? DEFAULT_REDIRECT_URI;

  const tokenRes = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });

  if (!tokenRes.ok) {
    throw new Error(`Google token exchange failed (${tokenRes.status})`);
  }

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };

  if (!tokenData.access_token) {
    throw new Error("Google token response missing access_token");
  }

  let email = "";
  const userInfoRes = await fetchFn(GOOGLE_USERINFO_ENDPOINT, {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  if (userInfoRes.ok) {
    const userInfo = (await userInfoRes.json()) as { email?: string };
    email = userInfo.email ?? "";
  }

  return {
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresIn: Number(tokenData.expires_in ?? 3600),
    email,
  };
}

export async function refreshAccessToken(
  refreshToken: string,
  options?: {
    clientId?: string;
    clientSecret?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<{ accessToken: string; expiresIn: number }> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const clientId = options?.clientId ?? process.env.GOOGLE_CLIENT_ID ?? "";
  const clientSecret = options?.clientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? "";

  const tokenRes = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    }),
  });

  if (!tokenRes.ok) {
    throw new Error(`Google token refresh failed (${tokenRes.status})`);
  }

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    expires_in?: number;
  };

  if (!tokenData.access_token) {
    throw new Error("Google refresh response missing access_token");
  }

  return {
    accessToken: tokenData.access_token,
    expiresIn: Number(tokenData.expires_in ?? 3600),
  };
}

export async function fetchCalendarEvents(
  accessToken: string,
  options: {
    timeMin?: string;
    timeMax?: string;
    syncToken?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<{ items: GoogleCalendarEventItem[]; nextSyncToken?: string }> {
  const fetchFn = options.fetchImpl ?? fetch;
  const params = new URLSearchParams({
    maxResults: "100",
  });

  if (options.syncToken) {
    params.set("syncToken", options.syncToken);
  } else {
    params.set("singleEvents", "true");
    params.set("orderBy", "startTime");
    if (options.timeMin) params.set("timeMin", options.timeMin);
    if (options.timeMax) params.set("timeMax", options.timeMax);
  }

  const res = await fetchFn(`${GOOGLE_CALENDAR_EVENTS_ENDPOINT}?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  if (!res.ok) {
    throw new Error(`Google Calendar events fetch failed (${res.status})`);
  }

  const data = (await res.json()) as {
    items?: GoogleCalendarEventItem[];
    nextSyncToken?: string;
  };

  return {
    items: Array.isArray(data.items) ? data.items : [],
    nextSyncToken: data.nextSyncToken,
  };
}

const MEETING_LINK_REGEX =
  /https:\/\/(?:meet\.google\.com\/[a-z-]+|(?:[\w-]+\.)?zoom\.us\/j\/[^\s<"']+|teams\.microsoft\.com\/l\/meetup-join\/[^\s<"']+)/i;

export function extractMeetingLink(event: GoogleCalendarEventItem): string | null {
  const videoEntry = event.conferenceData?.entryPoints?.find(
    (ep) => ep.entryPointType === "video" && typeof ep.uri === "string",
  );
  if (videoEntry?.uri) {
    return videoEntry.uri;
  }

  if (typeof event.hangoutLink === "string" && event.hangoutLink.trim().length > 0) {
    return event.hangoutLink.trim();
  }

  for (const field of [event.location, event.description]) {
    if (typeof field === "string") {
      const match = field.match(MEETING_LINK_REGEX);
      if (match) {
        return match[0];
      }
    }
  }

  return null;
}
