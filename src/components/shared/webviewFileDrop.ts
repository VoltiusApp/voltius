import i18n from "@/i18n";
import { appToast } from "@/services/appToast";
import { fromWebviewFiles, type ContentFile } from "@/services/uploads";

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
  return file.type === ZIP && !/\.[^./]+$/.test(file.name)
    ? new File([file], `${file.name}.zip`, { type: ZIP, lastModified: file.lastModified })
    : file;
}

// Call during the drop event: WebKit empties the DataTransfer once the handler returns.
export function droppedFiles(data: DataTransfer | null): ContentFile[] {
  const items = data?.items ? Array.from(data.items).filter((item) => item.kind === "file") : [];
  if (!items.length) return fromWebviewFiles(Array.from(data?.files ?? [], withZipExtension));
  const files: File[] = [];
  let folders = 0;
  for (const item of items) {
    if (item.webkitGetAsEntry?.()?.isDirectory) {
      folders += 1;
      continue;
    }
    const file = item.getAsFile();
    if (file) files.push(withZipExtension(file));
  }
  if (folders) appToast("warning", i18n.t("fileTransfer.common.foldersLeftOut"));
  return fromWebviewFiles(files);
}
