import crypto from "node:crypto";

export interface ErrorCaptureContext {
  requestId?: string;
  tenantId?: string;
  route?: string;
  source?: "http" | "worker";
  jobName?: string;
}

export interface ErrorReporter {
  readonly enabled: boolean;
  captureException(error: unknown, context?: ErrorCaptureContext): Promise<void>;
}

export interface ErrorReporterLogger {
  error(obj: unknown, msg: string): void;
}

const UUID_REGEX = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_TOKEN_REGEX = /\b[A-Za-z0-9_-]{32,}\b/g;

/**
 * Strips query strings and masks UUIDs/opaque tokens so PII and secrets never leave the process.
 */
export function sanitizeRoutePath(rawUrl: string | undefined): string {
  if (!rawUrl) return "/";
  const pathOnly = rawUrl.split("?")[0] ?? "/";
  return pathOnly.replace(UUID_REGEX, ":uuid").replace(LONG_TOKEN_REGEX, ":token");
}

function parseSentryDsn(dsn: string): { storeUrl: string; publicKey: string } | null {
  try {
    const parsed = new URL(dsn);
    const publicKey = parsed.username;
    const projectId = parsed.pathname.replace(/^\/+|\/+$/g, "");
    if (!publicKey || !projectId) return null;
    return {
      storeUrl: `${parsed.protocol}//${parsed.host}/api/${projectId}/store/`,
      publicKey,
    };
  } catch {
    return null;
  }
}

export function createErrorReporter(options: {
  dsn?: string;
  serviceName?: string;
  logger?: ErrorReporterLogger;
  fetchImpl?: typeof fetch;
}): ErrorReporter {
  const parsedDsn = options.dsn ? parseSentryDsn(options.dsn.trim()) : null;
  const fetchImpl = options.fetchImpl ?? fetch;
  const serviceName = options.serviceName?.trim() || "empulz-chat";

  return {
    enabled: Boolean(parsedDsn),
    async captureException(error, context = {}) {
      const errObj = error instanceof Error ? error : new Error(String(error));
      const sanitizedContext: ErrorCaptureContext = {
        requestId: context.requestId,
        tenantId: context.tenantId,
        route: context.route ? sanitizeRoutePath(context.route) : undefined,
        source: context.source ?? "http",
        jobName: context.jobName,
      };

      if (!parsedDsn) {
        options.logger?.error(
          {
            errorName: errObj.name,
            errorMessage: errObj.message,
            ...sanitizedContext,
          },
          "Captured unhandled error (structured fallback)",
        );
        return;
      }

      const eventPayload = {
        event_id: crypto.randomUUID().replace(/-/g, ""),
        timestamp: new Date().toISOString(),
        platform: "node",
        server_name: serviceName,
        level: "error",
        exception: {
          values: [
            {
              type: errObj.name,
              value: errObj.message,
            },
          ],
        },
        tags: {
          ...(sanitizedContext.requestId ? { request_id: sanitizedContext.requestId } : {}),
          ...(sanitizedContext.tenantId ? { tenant_id: sanitizedContext.tenantId } : {}),
          ...(sanitizedContext.route ? { route: sanitizedContext.route } : {}),
          ...(sanitizedContext.source ? { source: sanitizedContext.source } : {}),
        },
      };

      try {
        await fetchImpl(parsedDsn.storeUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${parsedDsn.publicKey}, sentry_client=empulz-chat/1.0`,
          },
          body: JSON.stringify(eventPayload),
        });
      } catch (sendErr) {
        options.logger?.error(
          { sendErr, ...sanitizedContext },
          "Failed to dispatch error to SENTRY_DSN",
        );
      }
    },
  };
}
