import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  Download,
  FileArchive,
  FileText,
  FileVideo,
  FolderOpen,
  Link2,
  Loader2,
  Menu,
  MessageSquare,
  Server,
  SlidersHorizontal,
} from "lucide-react";
import { listDownloads, rememberDownload } from "../../lib/downloads";
import {
  listSharedItems,
  type SharedFileDto,
  type SharedItemDto,
  type SharedItemSort,
  type SharedItemType,
} from "../../lib/messages-api";
import { formatAttachmentSize, sanitizeAttachmentUrl } from "../messages/message-list";
import { Button } from "../ui/button";

const TABS: ReadonlyArray<{ value: SharedItemType; label: string; noun: string }> = [
  { value: "all", label: "All files", noun: "files" },
  { value: "photos", label: "Photos", noun: "photos" },
  { value: "videos", label: "Videos", noun: "videos" },
  { value: "docs", label: "Docs", noun: "docs" },
  { value: "links", label: "Links", noun: "links" },
];

type Show = "everyone" | "mine" | "downloaded";
interface Filters {
  /** Empty for all servers */
  serverId: string;
  sort: SharedItemSort;
  show: Show;
}
const NO_FILTERS: Filters = { serverId: "", sort: "latest", show: "everyone" };

const SORT_OPTIONS = [
  { value: "latest", label: "Latest first" },
  { value: "oldest", label: "Oldest first" },
] as const;
const SHOW_OPTIONS = [
  { value: "everyone", label: "From everyone" },
  { value: "mine", label: "Uploaded by me" },
  { value: "downloaded", label: "Downloaded" },
] as const;

/** One card: a file or the links of a message; downloads have no message to go back to. */
interface Card {
  id: string;
  serverName: string;
  place: string | null;
  date: string;
  file: SharedFileDto | null;
  links: string[];
  workspaceId: string;
  item: SharedItemDto | null;
}

interface FilesViewProps {
  servers: ReadonlyArray<{ id: string; name: string }>;
  mobileSidebarOpen: boolean;
  onOpenMobileSidebar: () => void;
  onBackToChannel: () => void;
  onShowInChat: (item: SharedItemDto) => void;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function matchesType(mimeType: string, type: SharedItemType): boolean {
  const isPhoto = mimeType.startsWith("image/");
  const isVideo = mimeType.startsWith("video/");
  if (type === "photos") return isPhoto;
  if (type === "videos") return isVideo;
  if (type === "docs") return !isPhoto && !isVideo;
  return type === "all";
}

function downloadCards(
  type: SharedItemType,
  filters: Filters,
  servers: FilesViewProps["servers"],
): Card[] {
  const cards = listDownloads()
    .filter((d) => matchesType(d.mimeType, type))
    .filter((d) => !filters.serverId || d.workspaceId === filters.serverId)
    .map((d) => ({
      id: d.id,
      serverName: servers.find((s) => s.id === d.workspaceId)?.name ?? "A server you left",
      place: null,
      date: `Downloaded ${formatDate(d.downloadedAt)}`,
      file: d,
      links: [],
      workspaceId: d.workspaceId,
      item: null,
    }));
  return filters.sort === "oldest" ? cards.reverse() : cards;
}

function toCard(item: SharedItemDto): Card {
  return {
    id: item.id,
    serverName: item.workspaceName,
    place: `${item.senderName} in ${item.channelName ? `#${item.channelName}` : "a direct message"}`,
    date: formatDate(item.createdAt),
    file: item.file,
    links: item.links,
    workspaceId: item.workspaceId,
    item,
  };
}

function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
      <span className="w-16 shrink-0 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {label}
      </span>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={`min-h-8 max-w-full cursor-pointer truncate rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
            value === option.value
              ? "border-primary bg-[var(--accent-primary-soft)] text-primary"
              : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-text"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function FilePreview({ file }: { file: SharedFileDto | null }) {
  const imageUrl = file?.mimeType.startsWith("image/")
    ? sanitizeAttachmentUrl(file.thumbnailUrl ?? file.url)
    : null;
  if (imageUrl) {
    return <img src={imageUrl} alt="" loading="lazy" className="h-full w-full object-cover" />;
  }
  const Icon = !file
    ? Link2
    : file.mimeType.startsWith("video/")
      ? FileVideo
      : file.mimeType === "application/zip"
        ? FileArchive
        : FileText;
  return <Icon className="h-9 w-9 text-primary" aria-hidden="true" />;
}

/** Files and links of all servers in one place, shown instead of the chat. */
export function FilesView({
  servers,
  mobileSidebarOpen,
  onOpenMobileSidebar,
  onBackToChannel,
  onShowInChat,
}: FilesViewProps) {
  const [type, setType] = useState<SharedItemType>("all");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const isDownloads = filters.show === "downloaded";

  const itemsQuery = useInfiniteQuery({
    queryKey: ["shared-items", type, filters],
    queryFn: ({ pageParam }) =>
      listSharedItems({
        type,
        sort: filters.sort,
        mine: filters.show === "mine",
        workspaceId: filters.serverId || undefined,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !isDownloads,
    // New files arrive while this page is closed
    staleTime: 0,
  });

  const cards = isDownloads
    ? downloadCards(type, filters, servers)
    : (itemsQuery.data?.pages.flatMap((p) => p.items).map(toCard) ?? []);
  const activeFilters = (Object.keys(NO_FILTERS) as Array<keyof Filters>).filter(
    (key) => filters[key] !== NO_FILTERS[key],
  ).length;
  const noun = TABS.find((t) => t.value === type)!.noun;

  return (
    <main
      id="main-content"
      className="flex-1 min-w-0 lg:min-w-[480px] h-full flex flex-col overflow-y-auto p-4 sm:p-6 space-y-4"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            aria-label="Open navigation menu"
            aria-expanded={mobileSidebarOpen}
            onClick={onOpenMobileSidebar}
            className="lg:hidden inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <FolderOpen className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h1 className="font-display text-lg font-semibold text-text">Files</h1>
            <p className="text-[12.5px] text-muted">Files and links from all your servers.</p>
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={onBackToChannel} className="shrink-0">
          Back to Channel
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="File type" className="flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              aria-pressed={type === t.value}
              onClick={() => setType(t.value)}
              className={`min-h-9 cursor-pointer rounded-full px-4 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                type === t.value
                  ? "bg-primary text-primary-foreground"
                  : "glass-chip hover:text-primary"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((v) => !v)}
          className={`glass-chip inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-full px-4 text-[13px] font-semibold transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:ml-auto ${
            activeFilters > 0 || filtersOpen ? "text-primary" : ""
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          {activeFilters > 0 ? `Filters (${activeFilters})` : "Filters"}
        </button>
      </div>

      {filtersOpen && (
        <section aria-label="Filters" className="glass-card space-y-3 rounded-2xl p-4">
          <Chips
            label="Server"
            options={[
              { value: "", label: "All servers" },
              ...servers.map((s) => ({ value: s.id, label: s.name })),
            ]}
            value={filters.serverId}
            onChange={(serverId) => setFilters((f) => ({ ...f, serverId }))}
          />
          <Chips
            label="Order"
            options={SORT_OPTIONS}
            value={filters.sort}
            onChange={(sort) => setFilters((f) => ({ ...f, sort }))}
          />
          <Chips
            label="Show"
            options={SHOW_OPTIONS}
            value={filters.show}
            onChange={(show) => setFilters((f) => ({ ...f, show }))}
          />
          {activeFilters > 0 && (
            <Button size="sm" variant="outline" onClick={() => setFilters(NO_FILTERS)}>
              Clear filters
            </Button>
          )}
        </section>
      )}

      {!isDownloads && itemsQuery.isLoading ? (
        <div role="status" className="flex items-center justify-center p-8 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin mr-2 text-primary" />
          Loading {noun}...
        </div>
      ) : !isDownloads && itemsQuery.isError ? (
        <div
          role="alert"
          className="p-8 rounded-xl border border-dashed border-[var(--border-hairline)] text-center space-y-3"
        >
          <p className="text-sm text-danger">Failed to load {noun}.</p>
          <Button size="sm" variant="outline" onClick={() => void itemsQuery.refetch()}>
            Retry
          </Button>
        </div>
      ) : cards.length === 0 ? (
        <div className="p-8 rounded-xl border border-dashed border-[var(--border-hairline)] text-center text-sm text-[var(--text-muted)]">
          {isDownloads
            ? `No downloaded ${noun}. Files you download in this browser are listed here.`
            : `No ${noun} found.`}
        </div>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3">
          {cards.map((card) => {
            const { file, item } = card;
            const fileUrl = file && sanitizeAttachmentUrl(file.url);
            const name = file?.fileName ?? card.links[0] ?? "Link";
            return (
              <li key={card.id} className="glass-card flex flex-col overflow-hidden rounded-2xl">
                <div
                  className={`flex items-center justify-center bg-[var(--bg-canvas)]/60 ${file ? "h-28" : "h-16"}`}
                >
                  <FilePreview file={file} />
                </div>
                <div className="min-w-0 flex-1 space-y-1 px-3 pt-2.5 text-[11.5px] text-[var(--text-muted)]">
                  {file ? (
                    <p
                      title={file.fileName}
                      className="truncate text-[13px] font-semibold text-[var(--text-primary)]"
                    >
                      {file.fileName}
                    </p>
                  ) : (
                    card.links.map((link) => (
                      <a
                        key={link}
                        href={link}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={link}
                        className="block truncate text-[13px] font-semibold text-primary hover:underline"
                      >
                        {link.replace(/^https?:\/\/(www\.)?/i, "")}
                      </a>
                    ))
                  )}
                  <p
                    title={`Server: ${card.serverName}`}
                    className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]"
                  >
                    <Server className="h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
                    <span className="sr-only">Server: </span>
                    <span className="truncate">{card.serverName}</span>
                  </p>
                  <p className="truncate">
                    {[file && formatAttachmentSize(file.fileSize), card.place]
                      .filter(Boolean)
                      .join(" • ")}
                  </p>
                  <p>{card.date}</p>
                </div>
                <div className="flex items-center gap-2 p-3 pt-2">
                  {file && fileUrl && (
                    <a
                      href={fileUrl}
                      download={file.fileName}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => rememberDownload(card.workspaceId, file)}
                      aria-label={`Download ${file.fileName}`}
                      className="inline-flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      Download
                    </a>
                  )}
                  {item && (
                    <button
                      type="button"
                      aria-label={`Show ${name} in chat`}
                      title="Show in chat"
                      onClick={() => onShowInChat(item)}
                      className={`glass-chip inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-semibold hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                        file ? "w-8" : "flex-1 px-3"
                      }`}
                    >
                      <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      {!file && "Show in chat"}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!isDownloads && itemsQuery.hasNextPage && (
        <div className="flex justify-center">
          <Button
            size="sm"
            variant="outline"
            disabled={itemsQuery.isFetchingNextPage}
            onClick={() => void itemsQuery.fetchNextPage()}
          >
            {itemsQuery.isFetchingNextPage ? "Loading..." : "Load more"}
          </Button>
        </div>
      )}
    </main>
  );
}
