import { describe, it, expect } from "vitest";
import { buildApp, type DatabaseDependency, type ValkeyDependency } from "../app.js";

const testConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "error" as const,
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: "postgresql://empulz_app:empulz_app_dev_password@localhost:5433/empulz_chat",
  DATABASE_MIGRATION_URL: "postgresql://empulz:empulz_dev_password@localhost:5433/empulz_chat",
  VALKEY_URL: "redis://localhost:6380",
  AUTO_VERIFY_EMAIL: true,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

const healthyDb: DatabaseDependency = {
  query: async () => ({ rows: [{ "?column?": 1 }], rowCount: 1 }),
};

const healthyValkey: ValkeyDependency = {
  ping: async () => "PONG",
};

const EXPECTED_TAGS = [
  "System",
  "Auth",
  "Workspaces",
  "Channels",
  "Messages",
  "Search",
  "Integrations",
  "Attachments",
  "Push",
];

describe("Phase 0.7 OpenAPI 3.1 & Swagger UI", () => {
  it("serves interactive Swagger UI at GET /docs with 200 HTML", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    try {
      const res = await app.inject({
        method: "GET",
        url: "/docs",
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.body.toLowerCase()).toContain("swagger-ui");
    } finally {
      await app.close();
    }
  });

  it("serves valid OpenAPI 3.1 JSON spec at GET /docs/json and YAML at GET /docs/yaml", async () => {
    const app = await buildApp(
      { db: healthyDb, valkey: healthyValkey, config: testConfig },
      { logger: false },
    );

    try {
      const jsonRes = await app.inject({
        method: "GET",
        url: "/docs/json",
      });

      expect(jsonRes.statusCode).toBe(200);
      const spec = jsonRes.json() as {
        openapi: string;
        info: { title: string; version: string; description: string };
        tags: Array<{ name: string }>;
        components: { securitySchemes: { bearerAuth: { type: string; scheme: string } } };
        paths: Record<
          string,
          Record<string, { tags?: string[]; requestBody?: unknown; responses?: unknown }>
        >;
      };

      expect(spec.openapi).toBe("3.1.0");
      expect(spec.info.title).toBe("Empulz Chat API");
      expect(spec.info.version).toBe("1.0.0");
      expect(spec.info.description).toBe("Multi-tenant real-time team chat REST & WebSocket API");
      expect(spec.components.securitySchemes.bearerAuth).toMatchObject({
        type: "http",
        scheme: "bearer",
      });

      const declaredTagNames = spec.tags.map((t) => t.name);
      for (const tag of EXPECTED_TAGS) {
        expect(declaredTagNames).toContain(tag);
      }

      const usedTags = new Set<string>();
      for (const methods of Object.values(spec.paths)) {
        for (const op of Object.values(methods)) {
          for (const tag of op.tags ?? []) {
            usedTags.add(tag);
          }
        }
      }
      for (const tag of EXPECTED_TAGS) {
        expect(usedTags.has(tag)).toBe(true);
      }

      // Representative paths across all modules & Zod request/response bindings
      expect(spec.paths["/health"]?.get?.tags).toContain("System");
      expect(spec.paths["/ready"]?.get?.tags).toContain("System");
      expect(spec.paths["/api/v1/auth/signup"]?.post?.tags).toContain("Auth");
      expect(spec.paths["/api/v1/auth/signup"]?.post?.requestBody).toBeDefined();
      expect(spec.paths["/api/v1/auth/login"]?.post?.responses).toBeDefined();
      expect(spec.paths["/api/v1/auth/sessions"]?.get?.tags).toContain("Auth");
      expect(spec.paths["/api/v1/auth/sessions/other"]?.delete?.tags).toContain("Auth");
      expect(spec.paths["/api/v1/auth/sessions/{sessionId}"]?.delete?.tags).toContain("Auth");
      expect(spec.paths["/api/v1/auth/change-password"]?.post?.tags).toContain("Auth");
      expect(spec.paths["/api/v1/workspaces/{workspaceId}/audit-logs"]?.get?.tags).toContain(
        "Workspaces",
      );
      expect(spec.paths["/api/v1/invites/{token}"]?.get?.tags).toContain("Workspaces");
      expect(spec.paths["/api/v1/invites/{token}/accept"]?.post?.tags).toContain("Workspaces");
      expect(spec.paths["/api/v1/workspaces"]?.post?.tags).toContain("Workspaces");
      expect(spec.paths["/api/v1/workspaces/{workspaceId}/channels"]?.get?.tags).toContain(
        "Channels",
      );
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/archive"]?.post?.tags,
      ).toContain("Channels");
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/unarchive"]?.post?.tags,
      ).toContain("Channels");
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/members/{userId}"]?.delete
          ?.tags,
      ).toContain("Channels");
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/messages"]?.post?.tags,
      ).toContain("Messages");
      expect(
        spec.paths[
          "/api/v1/workspaces/{workspaceId}/channels/{channelId}/messages/{messageId}/thread"
        ]?.get?.tags,
      ).toContain("Messages");
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/messages/{messageId}/pin"]
          ?.post?.tags,
      ).toContain("Messages");
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/messages/{messageId}/pin"]
          ?.delete?.tags,
      ).toContain("Messages");
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/pins"]?.get?.tags,
      ).toContain("Messages");
      expect(spec.paths["/api/v1/workspaces/{workspaceId}/messages/search"]?.get?.tags).toContain(
        "Search",
      );
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/integrations/github/status"]?.get?.tags,
      ).toContain("Integrations");
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/integrations/google/status"]?.get?.tags,
      ).toContain("Integrations");
      expect(
        spec.paths["/api/v1/workspaces/{workspaceId}/attachments/presign"]?.post?.tags,
      ).toContain("Attachments");
      expect(spec.paths["/api/v1/push/vapid-public-key"]?.get?.tags).toContain("Push");
      expect(spec.paths["/api/v1/push/subscribe"]?.post?.tags).toContain("Push");
      expect(spec.paths["/api/v1/push/unsubscribe"]?.post?.tags).toContain("Push");

      const yamlRes = await app.inject({
        method: "GET",
        url: "/docs/yaml",
      });
      expect(yamlRes.statusCode).toBe(200);
      expect(yamlRes.body).toContain("openapi: 3.1.0");
      expect(yamlRes.body).toContain("title: Empulz Chat API");
    } finally {
      await app.close();
    }
  });
});
