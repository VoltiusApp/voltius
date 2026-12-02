import { invoke } from "@/lib/invoke";
import { saveSystemDialog as save } from "@/services/systemDialog";
import i18n from "@/i18n";
import { appToast } from "@/services/appToast";
import { documentDir, join } from "@tauri-apps/api/path";
import { getPlatformSync, isMobileShell } from "@/utils/platform";
import { downloadDirGet, downloadDirPick, downloadPublish, downloadTempPath } from "@/services/downloads";
import { needsPicker } from "@/components/terminal/androidDownloadDir";

const MIME: Record<string, string> = { json: "application/json", csv: "text/csv" };

export function notify(severity: "success" | "error", message: string) {
  appToast(severity, message);
}

function blobDownload(filename: string, content: string, ext: string) {
  const url = URL.createObjectURL(new Blob([content], { type: MIME[ext] ?? "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const reportFailure = (e: unknown) => {
  notify("error", i18n.t("common.toast.fileSaveFailed", { error: e instanceof Error ? e.message : String(e) }));
  return false;
};

/** Where a phone saves: the SFTP download folder (asked once on Android), through a temp file. */
async function saveToDownloads(filename: string, write: (path: string) => Promise<unknown>): Promise<string | null> {
  let dir = await downloadDirGet();
  if (needsPicker(dir)) dir = await downloadDirPick();
  if (!dir || needsPicker(dir)) return null;
  const temp = await downloadTempPath(crypto.randomUUID(), filename);
  if ((await write(temp)) === false) return null;
  await downloadPublish(temp, filename);
  return `${dir.displayName ?? dir.uri} › ${filename}`;
}

async function saveToPickedPath(filename: string, write: (path: string) => Promise<unknown>): Promise<string | null> {
  const ext = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  const path = await save({ defaultPath: filename, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (!path || (await write(path)) === false) return null;
  return path;
}

/**
 * Saves a file that `write` produces at the path it is given: a save dialog on desktop, the
 * download folder on phones. `write` resolving to `false` aborts quietly. Resolves false when
 * nothing was saved.
 */
export async function saveFileVia(filename: string, write: (path: string) => Promise<unknown>): Promise<boolean> {
  try {
    const saved = await (isMobileShell() ? saveToDownloads : saveToPickedPath)(filename, write);
    if (saved === null) return false;
    notify("success", i18n.t("common.toast.fileSaved", { path: saved }));
    return true;
  } catch (e) {
    return reportFailure(e);
  }
}

const writeText = (content: string) => (path: string) => invoke("fs_write_file", { path, content });

/** Asks where to save `content`, writes it, and toasts the outcome. Resolves false when cancelled or failed. */
export async function saveTextFile(filename: string, content: string): Promise<boolean> {
  const ext = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  // iOS: no save dialog and no blob downloads in WKWebView; Documents shows in the Files app.
  if (getPlatformSync() === "ios") {
    try {
      await writeText(content)(await join(await documentDir(), filename));
      notify("success", i18n.t("common.toast.fileSaved", { path: `Files › Voltius › ${filename}` }));
      return true;
    } catch (e) {
      return reportFailure(e);
    }
  }
  // The Android WebView has no native save dialog path we can write to directly.
  if (isMobileShell()) {
    blobDownload(filename, content, ext);
    return true;
  }
  return saveFileVia(filename, writeText(content));
}

/** Like saveTextFile, but on phones into the download folder where SFTP downloads land. */
export const exportTextFile = (filename: string, content: string) => saveFileVia(filename, writeText(content));
