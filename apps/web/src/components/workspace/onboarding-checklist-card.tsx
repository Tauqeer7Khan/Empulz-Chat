import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { ArrowRight, CheckCircle2, Circle, X } from "lucide-react";
import {
  completeOnboardingStep,
  getOnboardingStatus,
  governanceKeys,
  type OnboardingStepDto,
} from "../../lib/governance-api";

export interface OnboardingChecklistCardProps {
  workspaceId: string;
}

const DISMISS_STORAGE_PREFIX = "empulz:onboarding-dismissed:";

export function OnboardingChecklistCard({ workspaceId }: OnboardingChecklistCardProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(`${DISMISS_STORAGE_PREFIX}${workspaceId}`) === "1";
    } catch {
      return false;
    }
  });

  const onboardingQuery = useQuery({
    queryKey: governanceKeys.onboarding(workspaceId),
    queryFn: async () => {
      const res = await getOnboardingStatus(workspaceId);
      return res ?? null;
    },
    enabled: Boolean(workspaceId) && !dismissed,
    retry: false,
  });

  const completeMutation = useMutation({
    mutationFn: (stepKey: string) => completeOnboardingStep(workspaceId, stepKey),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: governanceKeys.onboarding(workspaceId) });
    },
  });

  const data = onboardingQuery.data;
  if (
    dismissed ||
    !data ||
    !Array.isArray(data.steps) ||
    data.steps.length === 0 ||
    data.isComplete
  ) {
    return null;
  }

  const total = data.totalCount || data.steps.length;
  const completed = data.completedCount;
  const percent = Math.round((completed / total) * 100);
  const radius = 14;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (percent / 100) * circumference;

  const handleDismiss = () => {
    try {
      localStorage.setItem(`${DISMISS_STORAGE_PREFIX}${workspaceId}`, "1");
    } catch {
      // ignore storage errors
    }
    setDismissed(true);
  };

  const handleStepAction = async (step: OnboardingStepDto) => {
    if (!step.completed) {
      await completeMutation.mutateAsync(step.stepKey);
    }
    if (step.targetUrl) {
      navigate(step.targetUrl);
    }
  };

  return (
    <div className="max-w-[760px] mx-auto w-full px-3 sm:px-5 mt-3 mb-1">
      <div
        data-testid="onboarding-checklist-card"
        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 shadow-sm"
      >
        <div className="flex items-center justify-between gap-3 mb-3">
          <div className="flex items-center gap-3">
            <div className="relative w-9 h-9 shrink-0 flex items-center justify-center">
              <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
                <circle
                  cx="18"
                  cy="18"
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  className="text-[var(--border-hairline)]"
                />
                <circle
                  cx="18"
                  cy="18"
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeDasharray={circumference}
                  strokeDashoffset={strokeDashoffset}
                  strokeLinecap="round"
                  className="text-primary transition-all duration-300"
                />
              </svg>
              <span className="absolute text-[9.5px] font-mono font-semibold text-[var(--text-primary)]">
                {percent}%
              </span>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Get started in this workspace
              </h3>
              <p className="text-xs text-[var(--text-muted)]">
                {completed} of {total} steps completed • {percent}%
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss onboarding checklist"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Hide
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {data.steps.map((step) => (
            <button
              key={step.id}
              type="button"
              disabled={completeMutation.isPending}
              onClick={() => void handleStepAction(step)}
              className={`flex items-center justify-between gap-2.5 text-left px-3 py-2 rounded-[var(--radius-control)] border transition-colors ${
                step.completed
                  ? "border-forest/25 bg-forest-soft text-muted"
                  : "border-[var(--border-hairline)] bg-background hover:border-primary/40 text-text"
              }`}
            >
              <div className="flex items-start gap-2 min-w-0">
                {step.completed ? (
                  <CheckCircle2 className="h-4 w-4 text-forest shrink-0 mt-0.5" />
                ) : (
                  <Circle className="h-4 w-4 text-[var(--text-muted)] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div
                    className={`text-xs font-medium truncate ${step.completed ? "line-through" : ""}`}
                  >
                    {step.title}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] truncate">
                    {step.description}
                  </div>
                </div>
              </div>
              {!step.completed && (
                <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
