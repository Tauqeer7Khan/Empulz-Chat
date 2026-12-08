import React, { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileArchive,
  Info,
  Loader2,
  UploadCloud,
} from "lucide-react";
import {
  IMPORTER_POLL_INTERVAL_MS,
  importerKeys,
  listImportJobs,
  startImportJob,
  type ImportJobStatus,
  type ImportSourceType,
  type WorkspaceImportJobDto,
} from "../../lib/importer-api";
import { useUiStore } from "../../stores/ui";
import { Button } from "../ui/button";
import { SETTINGS_CARD_CLASS } from "./settings-styles";

const MAX_IMPORT_FILE_BYTES = 100 * 1024 * 1024; // 100 MB

function StatusPill({ status }: { status: ImportJobStatus }) {
  if (status === "completed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-forest-soft px-2.5 py-0.5 text-[11px] font-medium text-forest">
        <CheckCircle2 className="h-3 w-3" />
        Completed
      </span>
    );
  }
  if (status === "processing") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2.5 py-0.5 text-[11px] font-medium text-primary">
        <Loader2 className="h-3 w-3 animate-spin" />
        Importing...
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-danger-soft)] px-2.5 py-0.5 text-[11px] font-medium text-danger">
        <AlertCircle className="h-3 w-3" />
        Failed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-warning-soft)] px-2.5 py-0.5 text-[11px] font-medium text-warning">
      <Clock className="h-3 w-3" />
      Pending
    </span>
  );
}

function computeProgressPercent(job: WorkspaceImportJobDto): number {
  const total = job.totalChannels + job.totalMessages + job.totalUsers;
  if (total <= 0) return job.status === "completed" ? 100 : 10;
  const done = job.importedChannels + job.importedMessages + job.importedUsers;
  return Math.min(100, Math.max(5, Math.round((done / total) * 100)));
}

export function WorkspaceImporterCard({ workspaceId }: { workspaceId: string }) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceType, setSourceType] = useState<ImportSourceType>("slack");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const jobsQuery = useQuery({
    queryKey: importerKeys.jobs(workspaceId),
    queryFn: () => listImportJobs(workspaceId),
    refetchInterval: (query) => {
      const jobs = query.state.data;
      const hasActive =
        Array.isArray(jobs) &&
        jobs.some((j) => j.status === "processing" || j.status === "pending");
      return hasActive ? IMPORTER_POLL_INTERVAL_MS : false;
    },
  });

  const jobs = jobsQuery.data ?? [];
  const activeJob = jobs.find((j) => j.status === "processing" || j.status === "pending") ?? null;

  const validateAndSelectFile = (file: File | null) => {
    setErrorMsg(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setErrorMsg("Only .zip export archives are supported.");
      return;
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setErrorMsg("Archive exceeds the 100 MB maximum file size.");
      return;
    }
    if (file.size === 0) {
      setErrorMsg("Selected archive file is empty.");
      return;
    }
    setSelectedFile(file);
  };

  const handleStartImport = async () => {
    if (!selectedFile || uploading) return;
    setErrorMsg(null);
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("sourceType", sourceType);
      formData.append("file", selectedFile);
      await startImportJob(workspaceId, formData);
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      await queryClient.invalidateQueries({ queryKey: importerKeys.jobs(workspaceId) });
      showToast("Workspace import started");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to start workspace import");
    } finally {
      setUploading(false);
    }
  };

  return (
    <section data-testid="workspace-importer-card" className={`${SETTINGS_CARD_CLASS} space-y-5`}>
      <div>
        <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
          Import Workspace Data (Slack &amp; Pumble)
        </h2>
        <p className="text-xs text-[var(--text-secondary)] mt-1">
          Migrate channels, message history, threads, reactions, and members from a Slack or Pumble
          export archive.
        </p>
      </div>

      {/* Platform Selector */}
      <div className="space-y-2">
        <span className="block text-xs font-medium text-[var(--text-secondary)]">
          Source Platform
        </span>
        <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1">
          {(["slack", "pumble"] as const).map((platform) => {
            const active = sourceType === platform;
            return (
              <button
                key={platform}
                type="button"
                onClick={() => setSourceType(platform)}
                className={`px-4 py-1.5 rounded-md text-xs font-semibold capitalize transition-colors ${
                  active
                    ? "bg-primary text-primary-foreground"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {platform}
              </button>
            );
          })}
        </div>
      </div>

      {/* Instructions Callout */}
      <div className="rounded-lg border border-info/25 bg-[var(--status-info-soft)] p-3.5 flex items-start gap-2.5 text-xs text-[var(--text-secondary)]">
        <Info className="h-4 w-4 text-info shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-medium text-[var(--text-primary)]">
            {sourceType === "slack" ? "How to export from Slack:" : "How to export from Pumble:"}
          </p>
          {sourceType === "slack" ? (
            <p>
              Go to <strong>Workspace Settings &rarr; Import/Export Data &rarr; Export</strong>,
              choose your date range, and upload the downloaded <code>.zip</code> archive containing{" "}
              <code>users.json</code>, <code>channels.json</code>, and channel folders.
            </p>
          ) : (
            <p>
              Go to{" "}
              <strong>Workspace Settings &rarr; Import &amp; Export &rarr; Export Data</strong> in
              Pumble and upload the generated <code>.zip</code> archive containing{" "}
              <code>users.json</code>, <code>channels.json</code>, and message JSON files.
            </p>
          )}
        </div>
      </div>

      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          const file = e.dataTransfer.files?.[0] ?? null;
          validateAndSelectFile(file);
        }}
        onClick={() => fileInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        className={`rounded-xl border-2 border-dashed p-6 text-center cursor-pointer transition-colors ${
          isDragging
            ? "border-primary bg-[var(--accent-primary-soft)]"
            : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-primary/50"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(e) => validateAndSelectFile(e.target.files?.[0] ?? null)}
        />
        <UploadCloud className="h-7 w-7 mx-auto text-[var(--text-muted)] mb-2" />
        {selectedFile ? (
          <div className="flex items-center justify-center gap-2 text-xs font-medium text-[var(--text-primary)]">
            <FileArchive className="h-4 w-4 text-primary" />
            <span>{selectedFile.name}</span>
            <span className="text-[var(--text-muted)]">
              ({(selectedFile.size / (1024 * 1024)).toFixed(2)} MB)
            </span>
          </div>
        ) : (
          <div className="space-y-1">
            <p className="text-xs font-medium text-[var(--text-primary)]">
              Drop your <code>.zip</code> export archive here, or click to browse
            </p>
            <p className="text-[11px] text-[var(--text-muted)]">Maximum file size: 100 MB</p>
          </div>
        )}
      </div>

      {errorMsg && (
        <p className="text-xs text-danger flex items-center gap-1.5">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {errorMsg}
        </p>
      )}

      <div className="flex justify-end">
        <Button type="button" onClick={handleStartImport} disabled={!selectedFile || uploading}>
          {uploading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
              Uploading Archive...
            </>
          ) : (
            "Start Import"
          )}
        </Button>
      </div>

      {/* Live Progress Card */}
      {activeJob && (
        <div
          data-testid="import-live-progress"
          className="rounded-lg border border-primary/30 bg-[var(--bg-canvas)] p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs font-semibold text-[var(--text-primary)] capitalize">
              Active {activeJob.sourceType} Import
            </div>
            <StatusPill status={activeJob.status} />
          </div>

          <div className="h-2 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
            <div
              className="h-full bg-primary transition-all duration-500"
              style={{ width: `${computeProgressPercent(activeJob)}%` }}
            />
          </div>

          <div className="grid grid-cols-3 gap-3 text-xs">
            <div className="rounded-md bg-[var(--bg-elevated)] p-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">Channels</div>
              <div className="font-semibold text-[var(--text-primary)] mt-0.5">
                {activeJob.importedChannels} / {activeJob.totalChannels}
              </div>
            </div>
            <div className="rounded-md bg-[var(--bg-elevated)] p-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">Messages</div>
              <div className="font-semibold text-[var(--text-primary)] mt-0.5">
                {activeJob.importedMessages} / {activeJob.totalMessages}
              </div>
            </div>
            <div className="rounded-md bg-[var(--bg-elevated)] p-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">Users Mapped</div>
              <div className="font-semibold text-[var(--text-primary)] mt-0.5">
                {activeJob.importedUsers}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Past Import History Table */}
      <div className="space-y-2 pt-2 border-t border-[var(--border-hairline)]">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Import History
        </h3>
        {jobsQuery.isLoading ? (
          <div className="text-xs text-[var(--text-muted)] py-3 flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Loading import history...
          </div>
        ) : jobs.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)] py-2">No workspace imports run yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                  <th className="py-2 pr-3 font-medium">Date</th>
                  <th className="py-2 pr-3 font-medium">Source</th>
                  <th className="py-2 pr-3 font-medium">Summary</th>
                  <th className="py-2 font-medium text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td className="py-2.5 pr-3 text-[var(--text-secondary)] whitespace-nowrap">
                      {new Date(job.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2.5 pr-3 capitalize font-medium text-[var(--text-primary)]">
                      {job.sourceType}
                    </td>
                    <td className="py-2.5 pr-3 text-[var(--text-secondary)]">
                      {job.importedChannels} ch &middot; {job.importedMessages} msgs &middot;{" "}
                      {job.importedUsers} users
                      {job.errorMessage && (
                        <p className="text-[11px] text-danger mt-0.5">{job.errorMessage}</p>
                      )}
                    </td>
                    <td className="py-2.5 text-right whitespace-nowrap">
                      <StatusPill status={job.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
