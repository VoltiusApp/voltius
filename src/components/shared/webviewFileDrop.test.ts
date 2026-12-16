// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ appToast: vi.fn(), invoke: vi.fn() }));
vi.mock("@/services/appToast", () => ({ appToast: h.appToast }));
vi.mock("@/lib/invoke", () => ({ invoke: h.invoke }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));

import { stageContentFile } from "@/services/uploads";
import { droppedFiles, listenFileDrag } from "./webviewFileDrop";
import { fakeFileDrag, fileItem, folderEntry, folderItem, type FakeItem } from "./webviewFileDrop.testing";

const file = new File(["hi"], "note.txt");
const dataOf = (e: DragEvent) => e.dataTransfer;
const dropData = (items: FakeItem[] | undefined, files: File[] = []) => dataOf(fakeFileDrag("drop", { items, files }));
const named = (got: { name: string; size: number }[]) => got.map((f) => [f.name, f.size]);

afterEach(() => vi.clearAllMocks());

describe("droppedFiles", () => {
  it("keeps files, leaves a folder it cannot read out and says so", async () => {
    const got = await droppedFiles(dropData([folderItem(), fileItem(file)]));
    expect(named(got)).toEqual([["note.txt", 2]]);
    expect(h.appToast).toHaveBeenCalledExactlyOnceWith("warning", "fileTransfer.common.foldersLeftOut");
  });

  it("skips an unreadable item without calling it a folder", async () => {
    const unreadable: FakeItem = { kind: "file", getAsFile: () => null, webkitGetAsEntry: () => null };
    expect(named(await droppedFiles(dropData([unreadable, fileItem(file)])))).toEqual([["note.txt", 2]]);
    expect(h.appToast).not.toHaveBeenCalled();
  });

  it("falls back to the file list when the drop has no items", async () => {
    expect(await droppedFiles(dropData(undefined, [file]))).toEqual([{ uri: expect.stringMatching(/^webview-file:/), name: "note.txt", size: 2 }]);
  });

  it("gives a zip without a .zip name its extension, even when the folder name has a dot", async () => {
    const zip = new File(["PK"], "Reports", { type: "application/zip" });
    const dotted = new File(["PK"], "v1.2", { type: "application/zip" });
    const kept = new File(["PK"], "a.ZIP", { type: "application/zip" });
    const plain = new File(["x"], "v1.2");
    expect(named(await droppedFiles(dropData([fileItem(zip), fileItem(dotted), fileItem(kept), fileItem(plain)])))).toEqual([
      ["Reports.zip", 2], ["v1.2.zip", 2], ["a.ZIP", 2], ["v1.2", 1],
    ]);
    expect(named(await droppedFiles(dropData(undefined, [dotted])))).toEqual([["v1.2.zip", 2]]);
  });

  it("walks a dropped folder into one entry that holds every file by its path", async () => {
    const a = new File(["alpha"], "a.txt");
    const b = new File(["beta"], "b.txt");
    const folder = folderEntry("v1.2", [a, folderEntry("sub", [b]), folderEntry("empty", [])]);
    const [entry, ...rest] = await droppedFiles(dropData([folderItem(folder), fileItem(file)]));
    expect(entry).toEqual({ uri: expect.stringMatching(/^webview-file:/), name: "v1.2", size: 9, isDir: true });
    expect(named(rest)).toEqual([["note.txt", 2]]);
    expect(h.appToast).not.toHaveBeenCalled();
    type Headers = Record<string, string>;
    h.invoke.mockImplementation(async (_command: string, _bytes: unknown, { headers }: { headers: Headers }) =>
      `/cache/voltius-uploads/t/${decodeURIComponent(headers.dir)}/${headers.name}`);
    expect(await stageContentFile(entry, "t", { dir: "0" })).toBe("/cache/voltius-uploads/t/0/v1.2");
    expect(h.invoke.mock.calls.map(([, , opts]) => (opts as { headers: Headers }).headers))
      .toEqual([
        { "transfer-id": "t", offset: "0", name: "a.txt", dir: "0%2Fv1.2" },
        { "transfer-id": "t", offset: "0", name: "b.txt", dir: "0%2Fv1.2%2Fsub" },
      ]);
  });

  it("leaves an empty folder out with the warning", async () => {
    expect(await droppedFiles(dropData([folderItem(folderEntry("empty", []))]))).toEqual([]);
    expect(h.appToast).toHaveBeenCalledExactlyOnceWith("warning", "fileTransfer.common.foldersLeftOut");
  });
});

describe("listenFileDrag", () => {
  const handlers = { over: vi.fn(() => true), leave: vi.fn(), drop: vi.fn() };
  let stop = () => {};
  const fire = (e: DragEvent) => {
    window.dispatchEvent(e);
    return e;
  };
  afterEach(() => stop());

  it("takes file drags from the page and hands over the drop", () => {
    stop = listenFileDrag(window, handlers);
    expect(fire(fakeFileDrag("dragenter", { x: 3, y: 4 })).defaultPrevented).toBe(true);
    const over = fire(fakeFileDrag("dragover", { x: 3, y: 4 }));
    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer!.dropEffect).toBe("copy");
    expect(handlers.over).toHaveBeenLastCalledWith(3, 4);
    const drop = fire(fakeFileDrag("drop", { x: 3, y: 4, items: [fileItem(file)], files: [file] }));
    expect(drop.defaultPrevented).toBe(true);
    expect(handlers.drop).toHaveBeenCalledExactlyOnceWith(3, 4, drop.dataTransfer);
  });

  it("refuses the drop effect where the target won't take it", () => {
    stop = listenFileDrag(window, { ...handlers, over: () => false });
    const over = fire(fakeFileDrag("dragover"));
    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer!.dropEffect).toBe("none");
  });

  it("ignores drags without files and stops listening when stopped", () => {
    stop = listenFileDrag(window, handlers);
    expect(fire(fakeFileDrag("dragover", { types: ["text/plain"] })).defaultPrevented).toBe(false);
    stop();
    fire(fakeFileDrag("drop"));
    expect(handlers.over).not.toHaveBeenCalled();
    expect(handlers.drop).not.toHaveBeenCalled();
  });
});
