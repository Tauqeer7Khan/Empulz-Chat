import crypto from "node:crypto";

export interface SpanLike {
  setAttribute(key: string, value: string | number | boolean): void;
  end(error?: unknown): void;
}

export interface Tracer {
  readonly enabled: boolean;
  startSpan(name: string, attributes?: Record<string, string | number | boolean>): SpanLike;
  traceAsync<T>(
    name: string,
    attributes: Record<string, string | number | boolean>,
    fn: (span: SpanLike) => Promise<T>,
  ): Promise<T>;
}

const NOOP_SPAN: SpanLike = {
  setAttribute: () => undefined,
  end: () => undefined,
};

export interface CreateTracerOptions {
  endpoint?: string;
  serviceName?: string;
  fetchImpl?: typeof fetch;
}

function toNanoString(ms: number): string {
  return (BigInt(Math.floor(ms)) * 1_000_000n).toString();
}

/**
 * Lightweight, zero-overhead OpenTelemetry-compatible tracer.
 * Falls back to static no-op spans when OTEL_EXPORTER_OTLP_ENDPOINT is unset.
 */
export function createTracer(options: CreateTracerOptions = {}): Tracer {
  const endpoint = options.endpoint?.trim().replace(/\/+$/, "");
  if (!endpoint) {
    return {
      enabled: false,
      startSpan: () => NOOP_SPAN,
      async traceAsync(_name, _attrs, fn) {
        return fn(NOOP_SPAN);
      },
    };
  }

  const serviceName = options.serviceName?.trim() || "empulz-chat";
  const fetchImpl = options.fetchImpl ?? fetch;

  const startSpan = (
    name: string,
    initialAttrs: Record<string, string | number | boolean> = {},
  ): SpanLike => {
    const traceId = crypto.randomBytes(16).toString("hex");
    const spanId = crypto.randomBytes(8).toString("hex");
    const startMs = Date.now();
    const attrs: Record<string, string | number | boolean> = { ...initialAttrs };
    let ended = false;

    return {
      setAttribute(key, value) {
        attrs[key] = value;
      },
      end(error?: unknown) {
        if (ended) return;
        ended = true;
        const endMs = Date.now();
        if (error) {
          attrs["error"] = true;
          attrs["error.message"] = error instanceof Error ? error.message : String(error);
        }

        const payload = {
          resourceSpans: [
            {
              resource: {
                attributes: [{ key: "service.name", value: { stringValue: serviceName } }],
              },
              scopeSpans: [
                {
                  scope: { name: "empulz-observability", version: "1.0.0" },
                  spans: [
                    {
                      traceId,
                      spanId,
                      name,
                      kind: 1,
                      startTimeUnixNano: toNanoString(startMs),
                      endTimeUnixNano: toNanoString(endMs),
                      attributes: Object.entries(attrs).map(([k, v]) => ({
                        key: k,
                        value:
                          typeof v === "number"
                            ? { intValue: Math.trunc(v) }
                            : typeof v === "boolean"
                              ? { boolValue: v }
                              : { stringValue: String(v) },
                      })),
                      status: error ? { code: 2 } : { code: 1 },
                    },
                  ],
                },
              ],
            },
          ],
        };

        void Promise.resolve(
          fetchImpl(`${endpoint}/v1/traces`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          }),
        ).catch(() => undefined);
      },
    };
  };

  return {
    enabled: true,
    startSpan,
    async traceAsync(name, attributes, fn) {
      const span = startSpan(name, attributes);
      try {
        const res = await fn(span);
        span.end();
        return res;
      } catch (err) {
        span.end(err);
        throw err;
      }
    },
  };
}
