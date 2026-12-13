// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ appToast: vi.fn() }));
vi.mock("@/services/appToast", () => ({ appToast: h.appToast }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));

import { droppedFiles, listenFileDrag } from "./webviewFileDrop";
import { fakeFileDrag, fileItem, folderItem, type FakeItem } from "./webviewFileDrop.testing";

const file = new File(["hi"], "note.txt");
const dataOf = (e: DragEvent) => e.dataTransfer;
const dropData = (items: FakeItem[] | undefined, files: File[] = []) => dataOf(fakeFileDrag("drop", { items, files }));
const named = (got: { name: string; size: number }[]) => got.map((f) => [f.name, f.size]);

afterEach(() => vi.clearAllMocks());

describe("droppedFiles", () => {
  it("keeps files, leaves folders out and says so", () => {
    const got = droppedFiles(dropData([folderItem(), fileItem(file)]));
    expect(named(got)).toEqual([["note.txt", 2]]);
    expect(h.appToast).toHaveBeenCalledExactlyOnceWith("warning", "fileTransfer.common.foldersLeftOut");
  });

  it("skips an unreadable item without calling it a folder", () => {
    const unreadable: FakeItem = { kind: "file", getAsFile: () => null, webkitGetAsEntry: () => null };
    expect(named(droppedFiles(dropData([unreadable, fileItem(file)])))).toEqual([["note.txt", 2]]);
    expect(h.appToast).not.toHaveBeenCalled();
  });

  it("falls back to the file list when the drop has no items", () => {
    expect(droppedFiles(dropData(undefined, [file]))).toEqual([{ uri: expect.stringMatching(/^webview-file:/), name: "note.txt", size: 2 }]);
  });

  it("gives a zip without an extension its .zip name", () => {
    const zip = new File(["PK"], "Reports", { type: "application/zip" });
    const kept = new File(["PK"], "a.zip", { type: "application/zip" });
    expect(named(droppedFiles(dropData([fileItem(zip), fileItem(kept)])))).toEqual([["Reports.zip", 2], ["a.zip", 2]]);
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
