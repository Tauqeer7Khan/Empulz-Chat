import type { AttachmentDto } from "@empulz/shared";
import { readPersonalList, writePersonalList } from "./personal-store";

const MAX_REMEMBERED = 200;

export interface DownloadedFile {
  id: string;
  workspaceId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  url: string;
  thumbnailUrl: string | null;
  downloadedAt: string;
}

/** Latest first, from all servers. */
export function listDownloads(): DownloadedFile[] {
  return readPersonalList<DownloadedFile>("downloads");
}

/** Remembers a file whose download link was clicked; a repeated download moves it to the top. */
export function rememberDownload(
  workspaceId: string | undefined,
  file: Pick<AttachmentDto, "id" | "fileName" | "fileSize" | "mimeType" | "url" | "thumbnailUrl">,
): void {
  if (!workspaceId) return;
  const { id, fileName, fileSize, mimeType, url, thumbnailUrl = null } = file;
  const others = readPersonalList<DownloadedFile>("downloads").filter((d) => d.id !== id);
  const entry: DownloadedFile = {
    id,
    workspaceId,
    fileName,
    fileSize,
    mimeType,
    url,
    thumbnailUrl,
    downloadedAt: new Date().toISOString(),
  };
  writePersonalList("downloads", [entry, ...others].slice(0, MAX_REMEMBERED));
}
