import { invoke } from "@/lib/invoke";
import { logFailure } from "@/lib/logger";
import { withLeaveLockSuppressed } from "@/services/leaveLockSuppression";
import { sftpExists, sftpUpload, sftpUploadDir, type TransferProgress } from "@/services/sftp";
import { joinPath, parentDir } from "@/components/filetransfer/moveTargetCore";
import { queueAfterConflicts } from "@/components/filetransfer/osDropPipeline";
import { isPlainName } from "@/components/filetransfer/remoteName";
import type { FileEntry } from "@/components/filetransfer/SFTPTypes";
import { useTransferQueueStore } from "@/stores/transferQueueStore";
import { getPlatformSync } from "@/utils/platform";

export interface ContentFile {
  uri: string;
  name: string;
  size: number;
  isDir?: boolean;
}

/** A file of a dropped folder; `path` runs from the folder's own name, e.g. `docs/a.txt`. */
export interface FolderFile { path: string; file: File }

type Held = File | FolderFile[];
type Progress = (p: TransferProgress) => void;

const CHUNK_BYTES = 4 * 1024 * 1024;
// Files the WebView holds (iOS picker, drops), keyed by the `uri` their ContentFile carries.
const webviewFiles = new Map<string, Held>();
let webviewSeq = 0;

function hold(held: Held, name: string, size: number): ContentFile {
  const uri = `webview-file:${++webviewSeq}`;
  webviewFiles.set(uri, held);
  return held instanceof File ? { uri, name, size } : { uri, name, size, isDir: true };
}

export function fromWebviewFiles(files: Iterable<File>): ContentFile[] {
  return [...files].map((file) => hold(file, file.name, file.size));
}

export function fromWebviewFolder(name: string, files: FolderFile[]): ContentFile {
  return hold(files, name, files.reduce((sum, { file }) => sum + file.size, 0));
}

// WKWebView's file input opens the iOS picker (Files, Photos, camera); Android has its own.
function pickInWebview(): Promise<ContentFile[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.hidden = true;
    const done = (files: ContentFile[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => done(fromWebviewFiles(input.files ?? [])), { once: true });
    input.addEventListener("cancel", () => done([]), { once: true });
    document.body.append(input);
    input.click();
  });
}

export function uploadPick(): Promise<ContentFile[]> {
  return withLeaveLockSuppressed(() =>
    getPlatformSync() === "ios" ? pickInWebview() : invoke<ContentFile[]>("upload_pick"));
}

const joinDir = (...parts: string[]) => parts.filter(Boolean).join("/");

async function stageChunks(file: File, tid: string, dir: string, onBytes: (bytes: number) => void): Promise<string> {
  let path = "";
  let offset = 0;
  const headers = { "transfer-id": tid, name: encodeURIComponent(file.name), ...(dir ? { dir: encodeURIComponent(dir) } : {}) };
  do {
    const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
    path = await invoke<string>("upload_stage_chunk", bytes, { headers: { ...headers, offset: String(offset) } });
    offset += CHUNK_BYTES;
    onBytes(bytes.length);
  } while (offset < file.size);
  return path;
}

async function stageFolder(files: FolderFile[], tid: string, dir: string, onBytes: (bytes: number) => void): Promise<string> {
  let root = "";
  for (const { path, file } of files) {
    const parts = path.split("/");
    const staged = await stageChunks(file, tid, joinDir(dir, ...parts.slice(0, -1)), onBytes);
    root ||= parts.slice(1).reduce(parentDir, staged);
  }
  return root;
}

// Same rule as Rust `scratch::safe_file_name`, which guards the local copy; this one guards the remote path.
function safeUploadName(name: string): string {
  const flat = name.replace(/[/\\\0]/g, "_");
  return isPlainName(flat.trim(), false) ? flat : "file";
}

function takeWebviewFile(uri: string): Held | undefined {
  const held = webviewFiles.get(uri);
  webviewFiles.delete(uri);
  return held;
}

interface StageOptions { held?: Held; dir?: string; onBytes?: (bytes: number) => void }

export async function stageContentFile(file: ContentFile, tid: string, { held = takeWebviewFile(file.uri), dir = "", onBytes = () => {} }: StageOptions = {}): Promise<string> {
  if (held instanceof File) return stageChunks(held, tid, dir, onBytes);
  if (held) return stageFolder(held, tid, dir, onBytes);
  const path = await invoke<string>("upload_stage", { uri: file.uri, name: file.name, transferId: tid, ...(dir ? { dir } : {}) });
  onBytes(file.size);
  return path;
}

export function clearStaged(tid: string): Promise<void> {
  return invoke<void>("upload_stage_clear", { transferId: tid }).catch(() => {});
}

function counting(total: number, progress: Progress): (bytes: number) => void {
  let transferred = 0;
  return (bytes) => progress({ transferred: (transferred += bytes), total });
}

/** Each item lands in its own numbered folder under `tid`; the caller clears them with `clearStaged(tid)`. */
export async function stageContentFiles(files: ContentFile[], tid: string, progress: Progress): Promise<string[]> {
  const held = files.map((file) => takeWebviewFile(file.uri));
  const onBytes = counting(files.reduce((sum, file) => sum + file.size, 0), progress);
  const paths: string[] = [];
  for (const [i, file] of files.entries()) paths.push(await stageContentFile(file, tid, { held: held[i], dir: String(i), onBytes }));
  return paths;
}

async function uploadOne(f: FileEntry, sftpId: string, cwd: string, tid: string, progress: Progress, held?: Held): Promise<void> {
  try {
    const tmp = await stageContentFile({ uri: f.path, name: f.name, size: f.size }, tid, { held, onBytes: counting(f.size, progress) });
    const upload = f.isDir ? sftpUploadDir : sftpUpload;
    await upload({ sftpId, localPath: tmp, remotePath: joinPath(cwd, f.name), transferId: tid });
  } finally {
    await clearStaged(tid);
  }
}

async function uploadEach(files: FileEntry[], sftpId: string, cwd: string, onDone: () => void): Promise<void> {
  const { runTransfer } = useTransferQueueStore.getState();
  await Promise.all(files.map((f) => {
    // The queue owns the selected file, including while waiting or retrying.
    let held = webviewFiles.get(f.path);
    webviewFiles.delete(f.path);
    return runTransfer(f.name, "→", async (tid, progress) => {
      await uploadOne(f, sftpId, cwd, tid, progress, held);
      held = undefined;
    }, onDone);
  }));
}

export async function uploadContentFiles(files: ContentFile[], sftpId: string, cwd: string, onDone: () => void): Promise<void> {
  const items: FileEntry[] = files.map((f) => ({ name: safeUploadName(f.name), path: f.uri, size: f.size, isDir: !!f.isDir }));
  await queueAfterConflicts(items, cwd, (p) => sftpExists(sftpId, p), (chosen) => {
    for (const f of files) if (!chosen.some((c) => c.path === f.uri)) webviewFiles.delete(f.uri);
    void uploadEach(chosen, sftpId, cwd, onDone).catch(logFailure("upload"));
  });
}
