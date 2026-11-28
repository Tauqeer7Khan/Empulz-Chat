import { describe, it, expect, vi } from "vitest";
import {
  GitHubFetchError,
  GitHubFetchSizeError,
  GitHubFetchTimeoutError,
  MAX_GITHUB_RESPONSE_BYTES,
  NonAllowlistedHostError,
  fetchGitHubJson,
} from "./github-fetcher.js";

describe("GitHub SSRF-safe API Fetcher", () => {
  it("fetches JSON from https://api.github.com with redirect='error' and optional bearer token", async () => {
    const fetchSpy = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.github.com/repos/octocat/Hello-World");
      expect(init?.redirect).toBe("error");
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer gho_test_token");
      return new Response(JSON.stringify({ full_name: "octocat/Hello-World" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const data = await fetchGitHubJson<{ full_name: string }>(
      "https://api.github.com/repos/octocat/Hello-World",
      { token: "gho_test_token", fetchImpl: fetchSpy as unknown as typeof fetch },
    );
    expect(data.full_name).toBe("octocat/Hello-World");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("blocks non-allowlisted hosts, loopback IPs, metadata endpoints, http://, credentials, and path traversal", async () => {
    const fetchSpy = vi.fn();
    const blockedUrls = [
      "http://api.github.com/repos/octocat/Hello-World",
      "https://127.0.0.1/repos/octocat/Hello-World",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/user",
      "https://evil.example.com/repos/octocat/Hello-World",
      "https://api.github.com.evil.com/user",
      "https://user:pass@api.github.com/user",
      "https://api.github.com:8443/user",
      "https://api.github.com/repos/octocat/../../admin",
      "https://api.github.com/repos/%2e%2e/admin",
    ];

    for (const url of blockedUrls) {
      await expect(
        fetchGitHubJson(url, { fetchImpl: fetchSpy as unknown as typeof fetch }),
      ).rejects.toThrow(NonAllowlistedHostError);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects 3xx redirect responses even if fetch returns them", async () => {
    const fetchSpy = vi.fn(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example.com/steal-token" },
      });
    });

    await expect(
      fetchGitHubJson("https://api.github.com/user", {
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    ).rejects.toThrow(NonAllowlistedHostError);
  });

  it("rejects responses larger than 256 KiB (via streaming or content-length)", async () => {
    const hugeBody = "x".repeat(MAX_GITHUB_RESPONSE_BYTES + 100);
    const fetchSpy = vi.fn(async () => new Response(hugeBody, { status: 200 }));

    await expect(
      fetchGitHubJson("https://api.github.com/repos/octocat/Hello-World", {
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    ).rejects.toThrow(GitHubFetchSizeError);
  });

  it("enforces timeout and throws GitHubFetchTimeoutError", async () => {
    const slowFetch = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );

    await expect(
      fetchGitHubJson("https://api.github.com/user", {
        timeoutMs: 25,
        fetchImpl: slowFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(GitHubFetchTimeoutError);
  });

  it("throws GitHubFetchError on non-2xx HTTP status", async () => {
    const fetchSpy = vi.fn(
      async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
    );

    await expect(
      fetchGitHubJson("https://api.github.com/repos/octocat/Missing", {
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    ).rejects.toThrow(GitHubFetchError);
  });
});
