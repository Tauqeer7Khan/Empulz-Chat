import { Navigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Button } from "../components/ui/button";
import {
  getLastWorkspaceId,
  listWorkspaces,
  setLastWorkspaceId,
  workspaceKeys,
} from "../lib/workspace-api";

export function RootRedirectView() {
  const workspacesQuery = useQuery({
    queryKey: workspaceKeys.all,
    queryFn: listWorkspaces,
  });

  if (workspacesQuery.isLoading) {
    return (
      <div
        role="status"
        aria-label="Loading workspaces"
        className="flex-1 flex items-center justify-center p-6"
      >
        <div className="w-full max-w-sm space-y-3 animate-pulse">
          <div className="h-6 bg-surface border border-border rounded-md w-2/3 mx-auto" />
          <div className="h-4 bg-surface border border-border rounded-md w-1/2 mx-auto" />
        </div>
      </div>
    );
  }

  if (workspacesQuery.isError) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div
          role="alert"
          className="max-w-md w-full bg-surface border border-border rounded-xl p-6 text-center space-y-4"
        >
          <h1 className="text-lg font-semibold text-text">Could not load workspaces</h1>
          <p className="text-sm text-muted">
            {workspacesQuery.error instanceof Error
              ? workspacesQuery.error.message
              : "Unexpected error loading your workspaces."}
          </p>
          <Button onClick={() => workspacesQuery.refetch()} className="gap-2">
            <RefreshCw className="h-4 w-4" />
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const workspaces = workspacesQuery.data ?? [];
  if (workspaces.length === 0) {
    return <Navigate to="/onboarding" replace />;
  }

  const lastId = getLastWorkspaceId();
  const matched = lastId ? workspaces.find((ws) => ws.id === lastId) : undefined;
  const target = matched ?? workspaces[0]!;
  setLastWorkspaceId(target.id);

  return <Navigate to={`/w/${target.id}`} replace />;
}
