import { describe, it, test, expect } from "vitest";
import type { Folder } from "@/types";
import { folderItemCounter, folderLabels, folderOptionsFor, folderSubtreeIds, foldersOutsideSubtree, itemsInFolderSubtree, rootedParentId } from "./folderTree";

function folder(id: string, parent?: string): Folder {
  return {
    id,
    name: id,
    object_type: "connection",
    parent_folder_id: parent,
    vault_id: "personal",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    clocks: {},
  } as Folder;
}

test("a folder's label carries its path from the top, also when parents form a circle or are missing", () => {
  const labels = folderLabels([folder("a"), folder("b", "a"), folder("c", "b"), folder("orphan", "gone"), folder("x", "y"), folder("y", "x")]);
  expect(labels.get("c")).toEqual({ name: "c", path: "a / b / c" });
  expect(labels.get("orphan")).toEqual({ name: "orphan", path: "orphan" });
  expect(labels.get("x")).toEqual({ name: "x", path: "y / x" });
});

describe("folderSubtreeIds", () => {
  it("collects the root and every nested descendant", () => {
    const folders = [folder("root"), folder("child", "root"), folder("grandchild", "child"), folder("sibling")];
    expect(folderSubtreeIds(folders, "root")).toEqual(new Set(["root", "child", "grandchild"]));
  });

  it("returns just the root when it has no children", () => {
    expect(folderSubtreeIds([folder("root"), folder("other")], "root")).toEqual(new Set(["root"]));
  });

  it("terminates on a parent cycle", () => {
    expect(folderSubtreeIds([folder("a", "b"), folder("b", "a")], "a")).toEqual(new Set(["a", "b"]));
  });
});

describe("foldersOutsideSubtree", () => {
  it("drops the root and its descendants, keeps everything else", () => {
    const folders = [folder("root"), folder("child", "root"), folder("sibling"), folder("nested", "sibling")];
    expect(foldersOutsideSubtree(folders, "root").map((f) => f.id)).toEqual(["sibling", "nested"]);
  });
});

describe("itemsInFolderSubtree", () => {
  it("picks up items filed in subfolders, not unfoldered or unrelated ones", () => {
    const folders = [folder("root"), folder("child", "root"), folder("other")];
    const items = [
      { id: "in-root", folder_id: "root" },
      { id: "in-child", folder_id: "child" },
      { id: "elsewhere", folder_id: "other" },
      { id: "top-level", folder_id: null },
    ];
    expect(itemsInFolderSubtree(items, folders, "root").map((i) => i.id)).toEqual(["in-root", "in-child"]);
  });
});

describe("folderOptionsFor", () => {
  it("offers only the folders of the asked-for object type", () => {
    const folders = [
      folder("hosts"),
      { ...folder("creds"), object_type: "keychain" },
      { ...folder("tunnels"), object_type: "port_forwarding" },
    ];
    expect(folderOptionsFor(folders, "keychain").map((f) => f.id)).toEqual(["creds"]);
    expect(folderOptionsFor(folders, "connection").map((f) => f.id)).toEqual(["hosts"]);
  });
});

test("a parent that is not visible counts as the root", () => {
  const known = new Set(["f1"]);
  expect(rootedParentId("f1", known)).toBe("f1");
  expect(rootedParentId("hidden", known)).toBeNull();
  expect(rootedParentId(undefined, known)).toBeNull();
});

describe("folderItemCounter", () => {
  it("counts items in nested subfolders toward every ancestor", () => {
    const folders = [folder("top"), folder("a", "top"), folder("b", "top"), folder("deep", "a")];
    const items = [{ folder_id: "a" }, { folder_id: "a" }, { folder_id: "deep" }, { folder_id: "b" }, { folder_id: null }];
    const count = folderItemCounter(items, folders);
    expect([count("top"), count("a"), count("b"), count("deep")]).toEqual([4, 3, 1, 1]);
  });

  it("returns 0 for a folder with nothing beneath it", () => {
    expect(folderItemCounter([], [folder("top")])("top")).toBe(0);
  });

  it("terminates on a parent cycle", () => {
    const count = folderItemCounter([{ folder_id: "a" }], [folder("a", "b"), folder("b", "a")]);
    expect([count("a"), count("b")]).toEqual([1, 1]);
  });
});
