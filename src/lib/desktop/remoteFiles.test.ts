import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { AUTO_FETCH_MAX_BYTES, AUTO_FETCH_MAX_FILES, autoFetch, filesDisabledReason, localPathsFor, topLevel, type RemoteFile } from "@/lib/desktop/remoteFiles";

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
      { index: 0, indices: [0, 1, 2], name: "d", isDir: true, fileCount: 2, bytes: 15 },
      { index: 3, indices: [3], name: "x.txt", isDir: false, fileCount: 1, bytes: 7 },
    ]);
  });

  test("carries every index under a folder that has no entry of its own", () => {
    const rows = topLevel([file(4, "d/a", 1), file(5, "d/b", 1)]);
    expect(rows).toEqual([{ index: 4, indices: [4, 5], name: "d", isDir: true, fileCount: 2, bytes: 2 }]);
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
  const files = [file(0, "a.txt"), file(1, "a (2).txt"), file(2, "d", null, true), file(3, "d/x"), file(4, "e/y"), file(5, "e/z")];
  const rows = topLevel(files);
  const row = (name: string) => rows.find((r) => r.name === name)!;
  const written = [
    { index: 0, path: "/out/a.txt" },
    { index: 1, path: "/out/a (2).txt" },
    { index: 2, path: "/out/d (2)" },
    { index: 3, path: "/out/d (2)/x" },
    { index: 4, path: "/out/e/y" },
    { index: 5, path: "/out/e/z" },
  ];

  test("each row keeps only the paths written for its own indices", () => {
    expect(localPathsFor(row("a.txt"), files, written)).toEqual(["/out/a.txt"]);
    expect(localPathsFor(row("a (2).txt"), files, written)).toEqual(["/out/a (2).txt"]);
  });

  test("a folder row resolves to its top-level path, once", () => {
    expect(localPathsFor(row("d"), files, written)).toEqual(["/out/d (2)"]);
    expect(localPathsFor(row("e"), files, written)).toEqual(["/out/e"]);
  });

  test("walks up Windows paths too", () => {
    expect(localPathsFor(row("e"), files, [{ index: 4, path: "C:\\out\\e\\y" }])).toEqual(["C:\\out\\e"]);
  });
});
