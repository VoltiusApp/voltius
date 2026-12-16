import type { TFunction } from "i18next";
import type { DesktopProtocol } from "@/utils/connectionType";

export interface RemoteFile { index: number; path: string; size: number | null; isDir: boolean }

export interface WrittenPath { index: number; path: string }

export interface TrayItem { index: number; indices: number[]; name: string; isDir: boolean; fileCount: number; bytes: number | null }

export interface RemoteList { listId: number; files: RemoteFile[]; rows: TrayItem[] }

export type FileItemStatus = "idle" | "fetching" | "zipping" | "ready" | "error";

export interface FileItem {
  status: FileItemStatus;
  paths?: string[];
  error?: string;
  owner?: number;
  transferId?: string;
  transferred?: number;
  total?: number;
}

export const FILES_ANCHOR = "data-files-anchor";

export const AUTO_FETCH_MAX_BYTES = 200 * 1024 * 1024;
export const AUTO_FETCH_MAX_FILES = 500;

export function topLevel(files: RemoteFile[]): TrayItem[] {
  const items = new Map<string, TrayItem>();
  for (const file of files) {
    const [name, ...rest] = file.path.split("/");
    const nested = rest.length > 0;
    let item = items.get(name);
    if (!item) {
      item = { index: file.index, indices: [], name, isDir: nested || file.isDir, fileCount: 0, bytes: 0 };
      items.set(name, item);
    }
    item.isDir ||= nested;
    item.indices.push(file.index);
    if (file.isDir) continue;
    item.fileCount += 1;
    item.bytes = item.bytes === null || file.size === null ? null : item.bytes + file.size;
  }
  return [...items.values()];
}

export function remoteList(listId: number, files: RemoteFile[]): RemoteList {
  return { listId, files, rows: topLevel(files) };
}

export function autoFetch(files: RemoteFile[]): boolean {
  const plain = files.filter((file) => !file.isDir);
  if (plain.length > AUTO_FETCH_MAX_FILES || plain.some((file) => file.size === null)) return false;
  return plain.reduce((sum, file) => sum + (file.size ?? 0), 0) <= AUTO_FETCH_MAX_BYTES;
}

export function filesDisabledReason(protocol: DesktopProtocol, fileCopy: boolean, viewOnly: boolean, t: TFunction): string | undefined {
  if (protocol === "vnc") return t("desktop.files.vncUnsupported");
  if (!fileCopy) return t("desktop.files.serverUnsupported");
  if (viewOnly) return t("desktop.files.viewOnly");
  return undefined;
}

const parentOf = (path: string) => path.replace(/[\\/][^\\/]+$/, "");

export function localPathsFor(row: TrayItem, files: RemoteFile[], written: WrittenPath[]): string[] {
  const depth = new Map(files.map((file) => [file.index, file.path.split("/").length]));
  const roots = new Set<string>();
  for (const { index, path } of written) {
    const levels = depth.get(index);
    if (levels === undefined || !row.indices.includes(index)) continue;
    roots.add(Array.from({ length: levels - 1 }).reduce<string>(parentOf, path));
  }
  return [...roots];
}

export function totalBytes(items: TrayItem[]): number | null {
  return items.reduce<number | null>((sum, item) => (sum === null || item.bytes === null ? null : sum + item.bytes), 0);
}
