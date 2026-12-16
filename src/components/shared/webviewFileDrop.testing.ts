export interface FakeEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  file?: (done: (file: File) => void) => void;
  createReader?: () => { readEntries: (done: (entries: FakeEntry[]) => void) => void };
}

export interface FakeItem { kind: string; getAsFile: () => File | null; webkitGetAsEntry: () => FakeEntry | { isDirectory: boolean } | null }

const fileEntry = (file: File): FakeEntry => ({ name: file.name, isFile: true, isDirectory: false, file: (done) => done(file) });

// Hands the children over one per batch, like a reader that pages, then an empty batch.
export function folderEntry(name: string, children: (File | FakeEntry)[]): FakeEntry {
  const createReader = () => {
    const left = children.map((child) => (child instanceof File ? fileEntry(child) : child));
    return { readEntries: (done: (entries: FakeEntry[]) => void) => done(left.splice(0, 1)) };
  };
  return { name, isFile: false, isDirectory: true, createReader };
}

export const fileItem = (file: File): FakeItem => ({ kind: "file", getAsFile: () => file, webkitGetAsEntry: () => fileEntry(file) });
/** Without a folder, the entry has no reader: WebKit lets the folder through but not its contents. */
export const folderItem = (folder?: FakeEntry): FakeItem => ({ kind: "file", getAsFile: () => null, webkitGetAsEntry: () => folder ?? { isDirectory: true } });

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
