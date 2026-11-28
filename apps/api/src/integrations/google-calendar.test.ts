import { describe, it, expect, vi } from "vitest";
import { NonAllowlistedHostError } from "./github-fetcher.js";
import { GoogleFetchError, checkGoogleFreeBusy, fetchGoogleJson } from "./google-calendar.js";

describe("Google Calendar SSRF-safe API Fetcher & FreeBusy Client", () => {
  it("allows https://www.googleapis.com and https://oauth2.googleapis.com", async () => {
    const fetchSpy = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      return new Response(JSON.stringify({ ok: true, url: String(input) }), { status: 200 });
    });

    const res1 = await fetchGoogleJson<{ ok: boolean }>(
      "https://www.googleapis.com/oauth2/v2/userinfo",
      { token: "ya29.test", fetchImpl: fetchSpy as unknown as typeof fetch },
    );
    expect(res1.ok).toBe(true);

    const res2 = await fetchGoogleJson<{ ok: boolean }>("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: "grant_type=authorization_code",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(res2.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("rejects non-allowlisted hosts, http://, traversal, and 3xx redirects", async () => {
    const fetchSpy = vi.fn(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example.com/" },
      });
    });

    const blocked = [
      "https://api.github.com/user",
      "http://www.googleapis.com/calendar/v3/freeBusy",
      "https://169.254.169.254/latest/meta-data/",
      "https://www.googleapis.com.evil.com/calendar/v3/freeBusy",
      "https://user:pass@www.googleapis.com/oauth2/v2/userinfo",
      "https://www.googleapis.com:8443/calendar/v3/freeBusy",
      "https://www.googleapis.com/calendar/../admin",
    ];

    for (const url of blocked) {
      await expect(
        fetchGoogleJson(url, { fetchImpl: fetchSpy as unknown as typeof fetch }),
      ).rejects.toThrow(NonAllowlistedHostError);
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    await expect(
      fetchGoogleJson("https://www.googleapis.com/calendar/v3/freeBusy", {
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    ).rejects.toThrow(NonAllowlistedHostError);
  });

  it("parses primary calendar busy intervals from FreeBusy API", async () => {
    const busyFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://www.googleapis.com/calendar/v3/freeBusy");
      expect(init?.method).toBe("POST");
      const parsedBody = JSON.parse(String(init?.body)) as {
        timeMin: string;
        timeMax: string;
        items: Array<{ id: string }>;
      };
      expect(parsedBody.items).toEqual([{ id: "primary" }]);

      return new Response(
        JSON.stringify({
          calendars: {
            primary: {
              busy: [
                {
                  start: "2026-11-28T10:00:00Z",
                  end: "2026-11-28T10:30:00Z",
                },
              ],
            },
          },
        }),
        { status: 200 },
      );
    });

    const busyResult = await checkGoogleFreeBusy(
      "ya29.access",
      "2026-11-28T10:00:00Z",
      "2026-11-28T10:15:00Z",
      { fetchImpl: busyFetch as unknown as typeof fetch },
    );
    expect(busyResult).toEqual({
      isBusy: true,
      nextBusyStart: "2026-11-28T10:00:00Z",
      nextBusyEnd: "2026-11-28T10:30:00Z",
    });

    const freeFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ calendars: { primary: { busy: [] } } }), { status: 200 }),
    );
    const freeResult = await checkGoogleFreeBusy(
      "ya29.access",
      "2026-11-28T11:00:00Z",
      "2026-11-28T11:15:00Z",
      { fetchImpl: freeFetch as unknown as typeof fetch },
    );
    expect(freeResult).toEqual({ isBusy: false });
  });

  it("throws GoogleFetchError on upstream 401/500", async () => {
    const errFetch = vi.fn(
      async () => new Response(JSON.stringify({ error: "invalid_token" }), { status: 401 }),
    );
    await expect(
      checkGoogleFreeBusy("bad", "2026-11-28T10:00:00Z", "2026-11-28T10:15:00Z", {
        fetchImpl: errFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(GoogleFetchError);
  });
});
