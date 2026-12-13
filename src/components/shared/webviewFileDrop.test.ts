// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { droppedFiles, listenFileDrag } from "./webviewFileDrop";

const file = new File(["hi"], "note.txt");
const entry = (isDirectory: boolean, held: File | null) => ({ kind: "file", getAsFile: () => held, webkitGetAsEntry: () => ({ isDirectory }) });
const data = (value: Record<string, unknown>) => value as unknown as DataTransfer;

function dragEvent(type: string, types = ["Files"]) {
  const e = new Event(type, { cancelable: true }) as DragEvent;
  Object.defineProperty(e, "dataTransfer", { value: { types, items: [entry(false, file), { kind: "string" }], files: [file] } });
  Object.defineProperty(e, "clientX", { value: 3 });
  Object.defineProperty(e, "clientY", { value: 4 });
  window.dispatchEvent(e);
  return e;
}

describe("droppedFiles", () => {
  it("keeps files and counts folders", () => {
    const got = droppedFiles(data({ types: ["Files"], items: [entry(true, null), entry(false, file), { kind: "string" }], files: [] }));
    expect(got.folders).toBe(1);
    expect(got.files.map((f) => [f.name, f.size])).toEqual([["note.txt", 2]]);
  });

  it("falls back to the file list when the drop has no items", () => {
    const got = droppedFiles(data({ types: ["Files"], files: [file] }));
    expect(got).toEqual({ files: [{ uri: expect.stringMatching(/^webview-file:/), name: "note.txt", size: 2 }], folders: 0 });
  });
});

describe("listenFileDrag", () => {
  const handlers = { over: vi.fn(), leave: vi.fn(), drop: vi.fn() };
  let stop = () => {};
  afterEach(() => {
    stop();
    vi.clearAllMocks();
  });

  it("reports file drags with the file count and takes the drop from the page", () => {
    stop = listenFileDrag(window, handlers);
    expect(dragEvent("dragenter").defaultPrevented).toBe(true);
    expect(dragEvent("dragover").defaultPrevented).toBe(true);
    expect(handlers.over).toHaveBeenLastCalledWith(3, 4, 1);
    const drop = dragEvent("drop");
    expect(drop.defaultPrevented).toBe(true);
    expect(handlers.drop).toHaveBeenCalledExactlyOnceWith(3, 4, drop.dataTransfer);
  });

  it("ignores drags without files and stops listening when stopped", () => {
    stop = listenFileDrag(window, handlers);
    expect(dragEvent("dragover", ["text/plain"]).defaultPrevented).toBe(false);
    stop();
    dragEvent("drop");
    expect(handlers.over).not.toHaveBeenCalled();
    expect(handlers.drop).not.toHaveBeenCalled();
  });
});
