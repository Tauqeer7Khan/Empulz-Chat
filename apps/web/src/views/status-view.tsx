import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, XCircle, RefreshCw, Activity, Server, Database } from "lucide-react";
import { fetchHealth, fetchReady } from "../lib/api-client";
import { Button } from "../components/ui/button";
import { SiteFooter } from "../components/site-footer";

export function StatusView() {
  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: fetchHealth,
  });

  const readyQuery = useQuery({
    queryKey: ["ready"],
    queryFn: fetchReady,
  });

  const isLoading = healthQuery.isLoading || readyQuery.isLoading;
  const isError = healthQuery.isError || readyQuery.isError;
  const error = (healthQuery.error as Error)?.message || (readyQuery.error as Error)?.message;

  const handleRefresh = () => {
    void healthQuery.refetch();
    void readyQuery.refetch();
  };

  return (
    <div className="paper-canvas flex-1 overflow-y-auto bg-background text-text">
      <div className="relative z-10 p-6 max-w-4xl mx-auto w-full">
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="font-display text-2xl font-medium tracking-tight text-text">
              System Status
            </h1>
            <p className="text-sm text-muted">
              Live operational status of backend services (Fastify API, PostgreSQL, Valkey).
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleRefresh}
            disabled={isLoading}
            className="gap-2"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </Button>
        </div>

        {isLoading && (
          <div
            data-testid="status-loading"
            className="p-8 text-center border border-[var(--border-hairline)] rounded-[var(--radius-card)] bg-surface shadow-[var(--shadow-sm)]"
          >
            <Activity className="h-8 w-8 text-primary animate-pulse mx-auto mb-3" />
            <p className="text-sm font-medium text-text">Checking system status...</p>
          </div>
        )}

        {!isLoading && isError && (
          <div
            data-testid="status-error"
            className="p-6 border border-danger/30 rounded-[var(--radius-card)] bg-[var(--status-danger-soft)] mb-6"
          >
            <div className="flex items-center gap-3 text-danger mb-2">
              <XCircle className="h-5 w-5 shrink-0" />
              <h2 className="font-display font-medium text-base">Service Connectivity Degraded</h2>
            </div>
            <p className="text-sm text-muted">
              {error || "One or more required services are unreachable."}
            </p>
          </div>
        )}

        {!isLoading && (
          <div data-testid="status-content" className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Liveness Service Card */}
            <div className="p-5 border border-[var(--border-hairline)] rounded-[var(--radius-card)] bg-surface shadow-[var(--shadow-sm)] flex items-start justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Server className="h-5 w-5 text-primary" />
                  <h3 className="font-semibold text-sm">API Liveness (/health)</h3>
                </div>
                <p className="text-xs text-muted">Direct Fastify node server process liveness.</p>
              </div>
              {healthQuery.isSuccess ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-forest-soft text-forest border border-forest/20">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Operational</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--status-danger-soft)] text-danger border border-danger/20">
                  <XCircle className="h-3.5 w-3.5" />
                  <span>Failing</span>
                </span>
              )}
            </div>

            {/* Readiness Service Card */}
            <div className="p-5 border border-[var(--border-hairline)] rounded-[var(--radius-card)] bg-surface shadow-[var(--shadow-sm)] flex items-start justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Database className="h-5 w-5 text-primary" />
                  <h3 className="font-semibold text-sm">Infrastructure Readiness (/ready)</h3>
                </div>
                <p className="text-xs text-muted">
                  Postgres: {readyQuery.data?.database ?? "unknown"} | Valkey:{" "}
                  {readyQuery.data?.valkey ?? "unknown"}
                </p>
              </div>
              {readyQuery.isSuccess ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-forest-soft text-forest border border-forest/20">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Ready</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--status-danger-soft)] text-danger border border-danger/20">
                  <XCircle className="h-3.5 w-3.5" />
                  <span>Degraded</span>
                </span>
              )}
            </div>
          </div>
        )}
      </div>
      <SiteFooter className="relative z-10 mt-8 bg-surface" />
    </div>
  );
}
