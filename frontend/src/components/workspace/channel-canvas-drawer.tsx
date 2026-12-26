import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import {
  AlertTriangle,
  Bold,
  Check,
  CheckSquare,
  Clock,
  Code,
  FileText,
  Heading1,
  Heading2,
  Italic,
  LayoutTemplate,
  List,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { DrawerShell } from "../ui/drawer-shell";
import { hasRole, type CanvasVersionDto, type WorkspaceRole } from "@empulz/shared";
import { ApiError } from "../../lib/api-client";
import {
  canvasKeys,
  getCanvasVersions,
  getChannelCanvas,
  updateChannelCanvas,
} from "../../lib/canvas-api";
import { parseMarkdownToTipTapContent, serializeTipTapToMarkdown } from "../../lib/tiptap-markdown";
import type { ChannelDto, WorkspaceMemberDto } from "../../lib/workspace-api";
import { useRealtimeStore } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { CanvasTemplatesPanel } from "./canvas-templates-panel";
import type { CanvasTemplate } from "../../lib/canvas-templates";
import { Button } from "../ui/button";

const AUTOSAVE_DEBOUNCE_MS = 1500;

interface ChannelCanvasDrawerProps {
  workspaceId: string;
  channel: ChannelDto;
  myRole: WorkspaceRole;
  currentUserId: string;
  members: WorkspaceMemberDto[];
  onClose: () => void;
}

type SaveState = "idle" | "saving" | "saved" | "conflict" | "error";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "U";
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ChannelCanvasDrawer({
  workspaceId,
  channel,
  myRole,
  currentUserId,
  members,
  onClose,
}: ChannelCanvasDrawerProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);
  const realtimeEvent = useRealtimeStore(
    (s) => s.canvasEventsByChannel[`${workspaceId}:${channel.id}`],
  );

  const isDm = channel.type === "dm";
  const isArchived = !isDm && Boolean(channel.archivedAt);
  const isAnnouncementRestricted =
    !isDm && Boolean(channel.isAnnouncement) && !hasRole(myRole, "admin");
  const canEdit = !isDm && !isArchived && !isAnnouncementRestricted;

  const [showRevisions, setShowRevisions] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [updatedBy, setUpdatedBy] = useState<string | null>(null);

  const versionRef = useRef(0);
  const lastSavedMarkdownRef = useRef("");
  const isDirtyRef = useRef(false);
  const isFocusedRef = useRef(false);
  const suppressUpdateRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHandledRealtimeVersionRef = useRef(0);

  const memberById = useMemo(() => {
    const map = new Map<string, WorkspaceMemberDto>();
    for (const m of members) {
      map.set(m.id, m);
    }
    return map;
  }, [members]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const canvasQuery = useQuery({
    queryKey: canvasKeys.detail(workspaceId, channel.id),
    queryFn: () => getChannelCanvas(workspaceId, channel.id),
    enabled: !isDm,
  });

  const historyQuery = useQuery({
    queryKey: canvasKeys.history(workspaceId, channel.id),
    queryFn: () => getCanvasVersions(workspaceId, channel.id),
    enabled: !isDm && showRevisions,
  });

  const persistMarkdown = useCallback(
    async (markdown: string) => {
      if (!canEdit) return;
      setSaveState("saving");
      try {
        const saved = await updateChannelCanvas(
          workspaceId,
          channel.id,
          markdown,
          versionRef.current,
        );
        versionRef.current = saved.version;
        lastSavedMarkdownRef.current = saved.content.text;
        isDirtyRef.current = false;
        setVersion(saved.version);
        setUpdatedBy(saved.updatedBy);
        setSaveState("saved");
        queryClient.setQueryData(canvasKeys.detail(workspaceId, channel.id), saved);
        if (showRevisions) {
          void queryClient.invalidateQueries({
            queryKey: canvasKeys.history(workspaceId, channel.id),
          });
        }
      } catch (err) {
        if (
          err instanceof ApiError &&
          (err.statusCode === 409 || err.code === "VERSION_CONFLICT")
        ) {
          setSaveState("conflict");
        } else {
          setSaveState("error");
          showToast(err instanceof Error ? err.message : "Failed to save canvas", "error");
        }
      }
    },
    [canEdit, channel.id, queryClient, showRevisions, showToast, workspaceId],
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Placeholder.configure({
        placeholder: canEdit
          ? "Write shared notes, action items, links, or runbooks..."
          : "Canvas is read-only.",
      }),
    ],
    editable: canEdit,
    content: parseMarkdownToTipTapContent(""),
    editorProps: {
      attributes: {
        "aria-label": "Channel canvas editor",
        class:
          "prose prose-sm dark:prose-invert max-w-none min-h-[260px] focus:outline-none text-[13.5px] leading-relaxed text-[var(--text-primary)] [&_h1]:text-base [&_h1]:font-bold [&_h1]:mb-2 [&_h2]:mt-3 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:mb-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:rounded-lg [&_pre]:bg-[var(--code-bg)] [&_pre]:p-2.5 [&_pre]:text-xs [&_pre]:overflow-x-auto",
      },
    },
    onFocus: () => {
      isFocusedRef.current = true;
    },
    onBlur: () => {
      isFocusedRef.current = false;
    },
    onUpdate: ({ editor: instance }) => {
      if (suppressUpdateRef.current || !canEdit) return;
      const nextMd = serializeTipTapToMarkdown(instance.getJSON());
      isDirtyRef.current = nextMd !== lastSavedMarkdownRef.current;
      if (!isDirtyRef.current) return;

      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void persistMarkdown(nextMd);
      }, AUTOSAVE_DEBOUNCE_MS);
    },
  });

  useEffect(() => {
    if (editor) {
      editor.setEditable(canEdit);
    }
  }, [canEdit, editor]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [channel.id]);

  // Hydrate editor whenever channel canvas loads or reloads
  useEffect(() => {
    const data = canvasQuery.data;
    if (!data || !editor) return;
    if (isDirtyRef.current) return;

    suppressUpdateRef.current = true;
    editor.commands.setContent(parseMarkdownToTipTapContent(data.content.text), {
      emitUpdate: false,
    });
    suppressUpdateRef.current = false;

    versionRef.current = data.version;
    lastSavedMarkdownRef.current = data.content.text;
    isDirtyRef.current = false;
    setVersion(data.version);
    setUpdatedBy(data.updatedBy);
    setSaveState(data.version > 0 ? "saved" : "idle");
  }, [canvasQuery.data, editor]);

  // Handle incoming WS canvas.updated frames
  useEffect(() => {
    if (!realtimeEvent) return;
    if (realtimeEvent.version <= lastHandledRealtimeVersionRef.current) return;
    if (realtimeEvent.version <= versionRef.current) return;

    lastHandledRealtimeVersionRef.current = realtimeEvent.version;
    if (realtimeEvent.lastEditedByUserId === currentUserId) return;

    const editorMember = memberById.get(realtimeEvent.lastEditedByUserId);
    const editorName = editorMember?.displayName ?? "a teammate";

    if (!isDirtyRef.current && !isFocusedRef.current) {
      void queryClient.invalidateQueries({
        queryKey: canvasKeys.detail(workspaceId, channel.id),
      });
    } else {
      showToast(`Canvas updated by ${editorName}`);
    }
  }, [channel.id, currentUserId, memberById, queryClient, realtimeEvent, showToast, workspaceId]);

  const handleReloadAfterConflict = async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    isDirtyRef.current = false;
    const latest = await canvasQuery.refetch();
    if (latest.data && editor) {
      suppressUpdateRef.current = true;
      editor.commands.setContent(parseMarkdownToTipTapContent(latest.data.content.text), {
        emitUpdate: false,
      });
      suppressUpdateRef.current = false;
      versionRef.current = latest.data.version;
      lastSavedMarkdownRef.current = latest.data.content.text;
      setVersion(latest.data.version);
      setUpdatedBy(latest.data.updatedBy);
      setSaveState("saved");
    }
  };

  const handleRestoreVersion = async (item: CanvasVersionDto) => {
    if (!canEdit) return;
    setRestoringId(item.id);
    try {
      const saved = await updateChannelCanvas(
        workspaceId,
        channel.id,
        item.content.text,
        versionRef.current,
      );
      if (editor) {
        suppressUpdateRef.current = true;
        editor.commands.setContent(parseMarkdownToTipTapContent(saved.content.text), {
          emitUpdate: false,
        });
        suppressUpdateRef.current = false;
      }
      versionRef.current = saved.version;
      lastSavedMarkdownRef.current = saved.content.text;
      isDirtyRef.current = false;
      setVersion(saved.version);
      setUpdatedBy(saved.updatedBy);
      setSaveState("saved");
      queryClient.setQueryData(canvasKeys.detail(workspaceId, channel.id), saved);
      void queryClient.invalidateQueries({
        queryKey: canvasKeys.history(workspaceId, channel.id),
      });
      setShowRevisions(false);
      showToast(`Restored version v${item.version}`);
    } catch (err) {
      if (err instanceof ApiError && (err.statusCode === 409 || err.code === "VERSION_CONFLICT")) {
        setSaveState("conflict");
        showToast("Conflict detected while restoring — please reload", "error");
      } else {
        showToast(err instanceof Error ? err.message : "Failed to restore version", "error");
      }
    } finally {
      setRestoringId(null);
    }
  };

  const handleUseTemplate = (template: CanvasTemplate) => {
    if (!editor) return;
    const current = serializeTipTapToMarkdown(editor.getJSON()).trim();
    // Saved by the editor's own autosave, like typed text
    editor.commands.setContent(
      parseMarkdownToTipTapContent(current ? `${current}\n\n${template.text}` : template.text),
      { emitUpdate: true },
    );
    setShowTemplates(false);
  };

  const lastEditor = updatedBy ? memberById.get(updatedBy) : undefined;
  const lastEditorName = lastEditor?.displayName ?? (updatedBy ? "Teammate" : null);

  return (
    <DrawerShell
      ariaLabel="Channel canvas"
      testId="channel-canvas-drawer"
      icon={<FileText className="h-4 w-4 text-primary shrink-0" />}
      title="Canvas"
      titleBadge={
        version > 0 ? (
          <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[10px] text-[var(--text-muted)]">
            v{version}
          </span>
        ) : undefined
      }
      subtitle={`#${channel.name}`}
      headerActions={
        <>
          {canEdit && (
            <Button
              type="button"
              variant={showTemplates ? "primary" : "outline"}
              size="sm"
              disabled={!canvasQuery.data}
              onClick={() => {
                setShowTemplates((prev) => !prev);
                setShowRevisions(false);
              }}
              className="gap-1 text-xs h-7 px-2"
              aria-pressed={showTemplates}
            >
              <LayoutTemplate className="h-3.5 w-3.5" />
              <span>Templates</span>
            </Button>
          )}
          <Button
            type="button"
            variant={showRevisions ? "primary" : "outline"}
            size="sm"
            data-testid="canvas-revisions-button"
            onClick={() => {
              setShowRevisions((prev) => !prev);
              setShowTemplates(false);
            }}
            className="gap-1 text-xs h-7 px-2"
            aria-label="Revisions"
            aria-pressed={showRevisions}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>Revisions</span>
          </Button>
        </>
      }
      closeAriaLabel="Close canvas"
      onClose={onClose}
      scrollable={false}
    >
      {/* Collaborator & Save Status Bar */}
      <div className="px-4 py-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]/60 flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5 min-w-0">
          {lastEditorName ? (
            <>
              <span
                aria-hidden="true"
                className="h-5 w-5 rounded-md bg-[var(--accent-primary-soft)] text-primary font-bold text-[10px] flex items-center justify-center shrink-0"
              >
                {getInitials(lastEditorName)}
              </span>
              <span className="text-[var(--text-secondary)] truncate">
                Edited by{" "}
                <strong className="font-medium text-[var(--text-primary)]">{lastEditorName}</strong>
              </span>
            </>
          ) : (
            <span className="text-[var(--text-muted)]">No edits yet</span>
          )}
        </div>

        <div className="shrink-0">
          {saveState === "saving" && (
            <span
              data-testid="canvas-save-status"
              className="inline-flex items-center gap-1 text-[var(--text-muted)]"
            >
              <Loader2 className="h-3 w-3 animate-spin" />
              Saving...
            </span>
          )}
          {saveState === "saved" && (
            <span
              data-testid="canvas-save-status"
              className="inline-flex items-center gap-1 text-forest"
            >
              <Check className="h-3 w-3" />
              Saved
            </span>
          )}
          {saveState === "conflict" && (
            <button
              type="button"
              data-testid="canvas-conflict-reload"
              onClick={() => void handleReloadAfterConflict()}
              className="inline-flex items-center gap-1 text-warning hover:underline font-medium cursor-pointer"
            >
              <AlertTriangle className="h-3 w-3" />
              Conflict detected — click to reload
            </button>
          )}
          {saveState === "error" && (
            <span data-testid="canvas-save-status" className="text-danger">
              Save failed
            </span>
          )}
        </div>
      </div>

      {/* Main Body: Editor OR Templates OR Version History */}
      {showTemplates && canEdit && editor ? (
        <CanvasTemplatesPanel
          canvasText={serializeTipTapToMarkdown(editor.getJSON()).trim()}
          onUse={handleUseTemplate}
        />
      ) : showRevisions ? (
        <div
          data-testid="canvas-revisions-panel"
          className="flex-1 overflow-y-auto p-3 space-y-2.5"
        >
          {historyQuery.isLoading ? (
            <div className="flex items-center justify-center py-8 text-xs text-[var(--text-muted)] gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading revisions...
            </div>
          ) : (historyQuery.data?.items.length ?? 0) === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-[var(--text-muted)]">
              No revisions yet. Start editing to create the first snapshot.
            </div>
          ) : (
            historyQuery.data!.items.map((item) => {
              const author = item.createdBy ? memberById.get(item.createdBy) : undefined;
              const authorName = author?.displayName ?? "Teammate";
              const isCurrent = item.version === version;
              return (
                <div
                  key={item.id}
                  data-testid={`canvas-revision-${item.version}`}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className=" text-[11px] font-semibold text-primary">
                        v{item.version}
                      </span>
                      <span className="text-[11px] text-[var(--text-primary)] font-medium truncate">
                        {authorName}
                      </span>
                    </div>
                    <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                      {formatTimestamp(item.createdAt)}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] line-clamp-3 whitespace-pre-wrap">
                    {item.content.text || "(Empty canvas)"}
                  </p>
                  {canEdit && !isCurrent && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={restoringId === item.id}
                      onClick={() => void handleRestoreVersion(item)}
                      className="h-7 px-2.5 text-[11px] gap-1"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {restoringId === item.id ? "Restoring..." : "Restore this version"}
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {canEdit && editor && (
            <div
              role="toolbar"
              aria-label="Canvas formatting"
              className="px-3 py-1.5 border-b border-[var(--border-hairline)] flex items-center gap-1 overflow-x-auto flex-nowrap shrink-0"
            >
              <button
                type="button"
                aria-label="Heading 1"
                onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                className={`p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer ${
                  editor.isActive("heading", { level: 1 })
                    ? "bg-[var(--bg-active)] text-primary"
                    : ""
                }`}
              >
                <Heading1 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Heading 2"
                onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                className={`p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer ${
                  editor.isActive("heading", { level: 2 })
                    ? "bg-[var(--bg-active)] text-primary"
                    : ""
                }`}
              >
                <Heading2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Bold"
                onClick={() => editor.chain().focus().toggleBold().run()}
                className={`p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer ${
                  editor.isActive("bold") ? "bg-[var(--bg-active)] text-primary" : ""
                }`}
              >
                <Bold className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Italic"
                onClick={() => editor.chain().focus().toggleItalic().run()}
                className={`p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer ${
                  editor.isActive("italic") ? "bg-[var(--bg-active)] text-primary" : ""
                }`}
              >
                <Italic className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Bullet list"
                onClick={() => editor.chain().focus().toggleBulletList().run()}
                className={`p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer ${
                  editor.isActive("bulletList") ? "bg-[var(--bg-active)] text-primary" : ""
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Task checkbox"
                onClick={() => editor.chain().focus().insertContent("- [ ] ").run()}
                className="p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              >
                <CheckSquare className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Code block"
                onClick={() => editor.chain().focus().toggleCodeBlock().run()}
                className={`p-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer ${
                  editor.isActive("codeBlock") ? "bg-[var(--bg-active)] text-primary" : ""
                }`}
              >
                <Code className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-4">
            {canvasQuery.isLoading ? (
              <div className="flex items-center justify-center py-10 text-xs text-[var(--text-muted)] gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading canvas...
              </div>
            ) : (
              <EditorContent editor={editor} />
            )}
          </div>
        </div>
      )}
    </DrawerShell>
  );
}
