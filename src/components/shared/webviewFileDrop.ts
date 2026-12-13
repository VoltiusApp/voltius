import { fromWebviewFiles, type ContentFile } from "@/services/uploads";

export interface DroppedFiles { files: ContentFile[]; folders: number }

interface FileDragHandlers {
  over: (x: number, y: number, count: number | null) => void;
  leave: () => void;
  drop: (x: number, y: number, data: DataTransfer | null) => void;
}

const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");

const fileItems = (data: DataTransfer | null) => (data?.items ? Array.from(data.items).filter((item) => item.kind === "file") : null);

export function listenFileDrag(win: Window, handlers: FileDragHandlers): () => void {
  const over = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    handlers.over(e.clientX, e.clientY, fileItems(e.dataTransfer)?.length ?? null);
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

// Call during the drop event: WebKit empties the DataTransfer once the handler returns.
export function droppedFiles(data: DataTransfer | null): DroppedFiles {
  const items = fileItems(data);
  if (!items?.length) return { files: fromWebviewFiles(data?.files ?? []), folders: 0 };
  const files: File[] = [];
  let folders = 0;
  for (const item of items) {
    const file = item.webkitGetAsEntry?.()?.isDirectory ? null : item.getAsFile();
    if (file) files.push(file);
    else folders += 1;
  }
  return { files: fromWebviewFiles(files), folders };
}
