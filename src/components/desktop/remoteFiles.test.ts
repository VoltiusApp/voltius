import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { AUTO_FETCH_MAX_BYTES, AUTO_FETCH_MAX_FILES, autoFetch, filesDisabledReason, localPathsFor, topLevel, type RemoteFile } from "./remoteFiles";

const file = (index: number, path: string, size: number | null = 1, isDir = false): RemoteFile => ({ index, path, size, isDir });
const t = ((k: string) => k) as unknown as TFunction;

describe("autoFetch", () => {
  test("accepts exactly 500 files and exactly 200 MB", () => {
    const many = Array.from({ length: AUTO_FETCH_MAX_FILES }, (_, i) => file(i, `f${i}`));
    expect(autoFetch(many)).toBe(true);
    expect(autoFetch([file(0, "big", AUTO_FETCH_MAX_BYTES)])).toBe(true);
  });

  test("refuses 501 files or one byte over 200 MB", () => {
    const many = Array.from({ length: AUTO_FETCH_MAX_FILES + 1 }, (_, i) => file(i, `f${i}`));
    expect(autoFetch(many)).toBe(false);
    expect(autoFetch([file(0, "big", AUTO_FETCH_MAX_BYTES + 1)])).toBe(false);
  });

  test("refuses when any size is unknown, ignoring directory entries", () => {
    expect(autoFetch([file(0, "a"), file(1, "b", null)])).toBe(false);
    expect(autoFetch([file(0, "d", null, true), file(1, "d/a")])).toBe(true);
  });
});

describe("topLevel", () => {
  test("folds a folder's files into one row with its count and bytes", () => {
    const rows = topLevel([file(0, "d", null, true), file(1, "d/a", 10), file(2, "d/b", 5), file(3, "x.txt", 7)]);
    expect(rows).toEqual([
      { index: 0, name: "d", isDir: true, fileCount: 2, bytes: 15 },
      { index: 3, name: "x.txt", isDir: false, fileCount: 1, bytes: 7 },
    ]);
  });

  test("keeps the first index when the folder has no entry of its own", () => {
    const rows = topLevel([file(4, "d/a", 1), file(5, "d/b", 1)]);
    expect(rows).toEqual([{ index: 4, name: "d", isDir: true, fileCount: 2, bytes: 2 }]);
  });

  test("an unknown size makes the row's bytes unknown", () => {
    expect(topLevel([file(0, "d/a", 1), file(1, "d/b", null)])[0].bytes).toBeNull();
  });
});

describe("filesDisabledReason", () => {
  test("names the first thing that blocks copying", () => {
    expect(filesDisabledReason("vnc", true, false, t)).toBe("desktop.files.vncUnsupported");
    expect(filesDisabledReason("rdp", false, false, t)).toBe("desktop.files.serverUnsupported");
    expect(filesDisabledReason("rdp", true, true, t)).toBe("desktop.files.viewOnly");
    expect(filesDisabledReason("rdp", true, false, t)).toBeUndefined();
  });
});

describe("localPathsFor", () => {
  test("matches the written name, including a renumbered one", () => {
    const written = ["/out/a.txt", "/out/d (2)", "/out/b (2).txt"];
    const item = (name: string) => ({ index: 0, name, isDir: false, fileCount: 1, bytes: 1 });
    expect(localPathsFor(item("a.txt"), written)).toEqual(["/out/a.txt"]);
    expect(localPathsFor(item("d"), written)).toEqual(["/out/d (2)"]);
    expect(localPathsFor(item("b.txt"), written)).toEqual(["/out/b (2).txt"]);
  });

  test("a lone item gets whatever was written", () => {
    expect(localPathsFor({ index: 0, name: "x", isDir: false, fileCount: 1, bytes: 1 }, ["C:\\out\\y"], true)).toEqual(["C:\\out\\y"]);
  });
});
