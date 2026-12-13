export interface FakeItem { kind: string; getAsFile: () => File | null; webkitGetAsEntry: () => { isDirectory: boolean } | null }

export const fileItem = (file: File): FakeItem => ({ kind: "file", getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: false }) });
export const folderItem = (): FakeItem => ({ kind: "file", getAsFile: () => null, webkitGetAsEntry: () => ({ isDirectory: true }) });

interface FakeDrag { x?: number; y?: number; types?: string[]; items?: FakeItem[]; files?: File[] }

// Like WebKit: only the drop exposes the dropped files; dragenter/dragover list none.
export function fakeFileDrag(type: string, { x = 0, y = 0, types = ["Files"], items, files = [] }: FakeDrag = {}): DragEvent {
  const drop = type === "drop";
  const e = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(e, "dataTransfer", { value: { types, items: drop ? items : [], files: drop ? files : [], dropEffect: "copy" } });
  Object.defineProperty(e, "clientX", { value: x });
  Object.defineProperty(e, "clientY", { value: y });
  return e;
}
