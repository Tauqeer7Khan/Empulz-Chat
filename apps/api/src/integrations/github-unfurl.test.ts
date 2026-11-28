import { describe, it, expect } from "vitest";
import { extractGitHubTargets, parseGitHubTargetUrl } from "./github-unfurl.js";

describe("GitHub URL Extractor & Target Parser", () => {
  it("extracts canonical issue, pull request, and repo URLs up to 3 unique targets", () => {
    const body = [
      "Check https://github.com/octocat/Hello-World/issues/42,",
      "and https://github.com/vercel/next.js/pull/1001!",
      "Duplicate: https://github.com/octocat/Hello-World/issues/42",
      "Repo: https://github.com/nodejs/node/",
      "Fourth link ignored: https://github.com/fastify/fastify",
    ].join(" ");

    const targets = extractGitHubTargets(body);
    expect(targets).toHaveLength(3);
    expect(targets[0]).toEqual({
      canonicalUrl: "https://github.com/octocat/Hello-World/issues/42",
      kind: "github_issue",
      apiUrl: "https://api.github.com/repos/octocat/Hello-World/issues/42",
      owner: "octocat",
      repo: "Hello-World",
      number: 42,
    });
    expect(targets[1]).toEqual({
      canonicalUrl: "https://github.com/vercel/next.js/pull/1001",
      kind: "github_pr",
      apiUrl: "https://api.github.com/repos/vercel/next.js/pulls/1001",
      owner: "vercel",
      repo: "next.js",
      number: 1001,
    });
    expect(targets[2]).toEqual({
      canonicalUrl: "https://github.com/nodejs/node",
      kind: "github_repo",
      apiUrl: "https://api.github.com/repos/nodejs/node",
      owner: "nodejs",
      repo: "node",
    });
  });

  it("extracts GitHub links wrapped in markdown link syntax", () => {
    const targets = extractGitHubTargets(
      "See [the PR](https://github.com/org/app-core/pull/77?w=1#discussion_r1)",
    );
    expect(targets).toEqual([
      {
        canonicalUrl: "https://github.com/org/app-core/pull/77",
        kind: "github_pr",
        apiUrl: "https://api.github.com/repos/org/app-core/pulls/77",
        owner: "org",
        repo: "app-core",
        number: 77,
      },
    ]);
  });

  it("ignores reserved GitHub paths, non-github.com hosts, and http:// URLs", () => {
    const ignored = [
      "https://github.com/login/oauth",
      "https://github.com/settings/profile",
      "https://github.com/orgs/acme",
      "https://github.com/apps/empulz",
      "https://gitlab.com/octocat/Hello-World",
      "https://gist.github.com/octocat/1234",
      "http://github.com/octocat/Hello-World",
      "https://github.com/octocat/Hello-World/blob/main/README.md",
      "https://github.com/user:pass@github.com/octocat/repo",
    ];

    for (const url of ignored) {
      expect(parseGitHubTargetUrl(url)).toBeNull();
    }
    expect(extractGitHubTargets(ignored.join(" "))).toEqual([]);
  });
});
