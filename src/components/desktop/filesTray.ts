import type { TFunction } from "i18next";
import type { DesktopProtocol } from "@/utils/connectionType";

export interface RemoteFile { index: number; path: string; size: number | null; isDir: boolean }

export interface TrayItem { index: number; name: string; isDir: boolean; fileCount: number; bytes: number | null }

export type FileItemStatus = "idle" | "fetching" | "ready" | "error";

export interface FileItem {
  status: FileItemStatus;
  paths?: string[];
  error?: string;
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
      item = { index: file.index, name, isDir: nested || file.isDir, fileCount: 0, bytes: 0 };
      items.set(name, item);
    }
    item.isDir ||= nested;
    if (file.isDir) continue;
    item.fileCount += 1;
    item.bytes = item.bytes === null || file.size === null ? null : item.bytes + file.size;
  }
  return [...items.values()];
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

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

const splitExt = (name: string): [string, string] => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
};

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function localPathsFor(item: TrayItem, written: string[], alone = false): string[] {
  if (alone) return written;
  const [stem, ext] = splitExt(item.name);
  const renumbered = new RegExp(`^${escapeRegex(stem)} \\(\\d+\\)${escapeRegex(ext)}$`);
  return written.filter((path) => {
    const name = baseName(path);
    return name === item.name || renumbered.test(name);
  });
}

export function totalBytes(items: TrayItem[]): number | null {
  return items.reduce<number | null>((sum, item) => (sum === null || item.bytes === null ? null : sum + item.bytes), 0);
}
