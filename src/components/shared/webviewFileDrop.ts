import i18n from "@/i18n";
import { appToast } from "@/services/appToast";
import { fromWebviewFiles, fromWebviewFolder, type ContentFile, type FolderFile } from "@/services/uploads";

interface FileDragHandlers {
  over: (x: number, y: number) => boolean;
  leave: () => void;
  drop: (x: number, y: number, data: DataTransfer | null) => void;
}

const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");

export function listenFileDrag(win: Window, handlers: FileDragHandlers): () => void {
  const over = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    if (!handlers.over(e.clientX, e.clientY) && e.dataTransfer) e.dataTransfer.dropEffect = "none";
  };
  const leave = (e: DragEvent) => {
    if (!e.relatedTarget) handlers.leave();
  };
  const drop = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    handlers.drop(e.clientX, e.clientY, e.dataTransfer);
  };
  const listeners = [["dragenter", over], ["dragover", over], ["dragleave", leave], ["drop", drop]] as const;
  for (const [type, fn] of listeners) win.addEventListener(type, fn);
  return () => {
    for (const [type, fn] of listeners) win.removeEventListener(type, fn);
  };
}

const ZIP = "application/zip";

// UIKit may hand a dragged folder over as a zip named after the folder, without an extension.
function withZipExtension(file: File): File {
  return file.type === ZIP && !/\.zip$/i.test(file.name)
    ? new File([file], `${file.name}.zip`, { type: ZIP, lastModified: file.lastModified })
    : file;
}

const entriesOf = (reader: FileSystemDirectoryReader) =>
  new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
const fileOf = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject));

async function folderFiles(folder: FileSystemDirectoryEntry, prefix = folder.name): Promise<FolderFile[]> {
  const reader = folder.createReader();
  const found: FolderFile[] = [];
  for (let batch = await entriesOf(reader); batch.length; batch = await entriesOf(reader)) {
    for (const entry of batch) {
      const path = `${prefix}/${entry.name}`;
      if (entry.isDirectory) found.push(...await folderFiles(entry as FileSystemDirectoryEntry, path));
      else if (entry.isFile) found.push({ path, file: await fileOf(entry as FileSystemFileEntry) });
    }
  }
  return found;
}

// Reads the DataTransfer before its first await: WebKit empties it once the drop handler returns.
export async function droppedFiles(data: DataTransfer | null): Promise<ContentFile[]> {
  const items = data?.items ? Array.from(data.items).filter((item) => item.kind === "file") : [];
  if (!items.length) return fromWebviewFiles(Array.from(data?.files ?? [], withZipExtension));
  const dropped = items.map((item) => {
    const entry = item.webkitGetAsEntry?.();
    return entry?.isDirectory ? (entry as FileSystemDirectoryEntry) : item.getAsFile();
  });
  const found: ContentFile[] = [];
  let leftOut = 0;
  for (const item of dropped) {
    if (item instanceof File) found.push(...fromWebviewFiles([withZipExtension(item)]));
    else if (item) {
      const files = await folderFiles(item).catch(() => []);
      if (files.length) found.push(fromWebviewFolder(item.name, files));
      else leftOut += 1;
    }
  }
  if (leftOut) appToast("warning", i18n.t("fileTransfer.common.foldersLeftOut"));
  return found;
}
