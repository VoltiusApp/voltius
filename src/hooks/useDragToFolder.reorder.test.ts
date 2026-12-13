// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useDragToFolder, type ReorderOptions } from "./useDragToFolder";

vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));

const RECT = { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;

const onDropToFolder = vi.fn(async () => {});
const onEject = vi.fn(async () => {});
const onMoveFolders = vi.fn(async () => {});

function reorderSpy(blockedReason: string | null = null) {
  return {
    axis: "x",
    onReorder: vi.fn(),
    blockedReason: vi.fn(() => blockedReason),
    onBlocked: vi.fn(),
  } satisfies ReorderOptions;
}

function list(listId: string, ids: string[], opts: { blocked?: string; folders?: boolean } = {}) {
  const container = document.createElement("div");
  container.setAttribute("data-reorder-list", listId);
  if (opts.blocked) container.setAttribute("data-reorder-blocked", opts.blocked);
  for (const id of ids) {
    const card = document.createElement("div");
    card.setAttribute("data-selectable-id", id);
    if (opts.folders) card.setAttribute("data-drop-folder", id);
    card.getBoundingClientRect = () => RECT;
    container.appendChild(card);
  }
  document.body.appendChild(container);
}

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-selectable-id="${id}"]`)!;

function render(reorder: ReorderOptions | undefined, selected: string[] = []) {
  return renderHook(() =>
    useDragToFolder({
      selectedIdSet: new Set(selected),
      folderIds: new Set(["f1", "f2"]),
      onDropToFolder,
      onEject,
      onMoveFolders,
      reorder,
    }),
  ).result.current;
}

function drag(
  start: (e: React.PointerEvent, id: string) => void,
  source: string,
  over: string,
  x: number,
  whileOver: () => void = () => {},
) {
  document.elementFromPoint = () => byId(over);
  const down = { button: 0, clientX: 0, clientY: 0, currentTarget: byId(source), stopPropagation: () => {} };
  act(() => {
    start(down as unknown as React.PointerEvent, source);
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: 20 }));
  });
  whileOver();
  act(() => {
    window.dispatchEvent(new MouseEvent("pointerup", { clientX: x, clientY: 20 }));
  });
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  document.body.style.cursor = "";
  vi.clearAllMocks();
});

describe("useDragToFolder reorder mode", () => {
  test("dropping on the right half of a card in the same list reorders after it", () => {
    list("hosts", ["a", "b", "c"]);
    const reorder = reorderSpy();
    drag(render(reorder).handleDragStart, "b", "c", 90);
    expect(reorder.onReorder).toHaveBeenCalledWith("hosts", ["b"], "c", "after");
    expect(onDropToFolder).not.toHaveBeenCalled();
  });

  test("without reorder options a drop on a card does nothing", () => {
    list("hosts", ["a", "b", "c"]);
    const reorder = reorderSpy();
    drag(render(undefined).handleDragStart, "b", "c", 90);
    expect(reorder.onReorder).not.toHaveBeenCalled();
    expect(onDropToFolder).not.toHaveBeenCalled();
  });

  test("a list marked blocked reports its reason instead of reordering", () => {
    list("pinned", ["a", "b", "c"], { blocked: "Unpin to reorder" });
    const reorder = reorderSpy();
    drag(render(reorder).handleDragStart, "b", "c", 90, () => {
      expect(document.body.style.cursor).toBe("not-allowed");
    });
    expect(reorder.onBlocked).toHaveBeenCalledWith("Unpin to reorder");
    expect(reorder.onReorder).not.toHaveBeenCalled();
    expect(document.body.style.cursor).toBe("");
  });

  test("a reason from blockedReason blocks the drop too", () => {
    list("hosts", ["a", "b", "c"]);
    const reorder = reorderSpy("Read-only vault");
    drag(render(reorder).handleDragStart, "b", "c", 10);
    expect(reorder.blockedReason).toHaveBeenCalledWith("hosts", ["b"]);
    expect(reorder.onBlocked).toHaveBeenCalledWith("Read-only vault");
    expect(reorder.onReorder).not.toHaveBeenCalled();
  });

  test("a selection with an id outside the target list does not reorder", () => {
    list("hosts", ["a", "b", "c"]);
    list("other", ["x"]);
    const reorder = reorderSpy();
    drag(render(reorder, ["b", "x"]).handleDragStart, "b", "c", 90);
    expect(reorder.onReorder).not.toHaveBeenCalled();
    expect(onDropToFolder).not.toHaveBeenCalled();
  });

  test("a folder dropped on the centre of another folder nests into it", () => {
    list("folders", ["f1", "f2"], { folders: true });
    const reorder = reorderSpy();
    drag(render(reorder).handleFolderDragStart, "f1", "f2", 50);
    expect(onMoveFolders).toHaveBeenCalledWith(["f1"], "f2");
    expect(reorder.onReorder).not.toHaveBeenCalled();
  });

  test("a folder dropped on the edge of another folder reorders", () => {
    list("folders", ["f1", "f2"], { folders: true });
    const reorder = reorderSpy();
    drag(render(reorder).handleFolderDragStart, "f1", "f2", 10);
    expect(reorder.onReorder).toHaveBeenCalledWith("folders", ["f1"], "f2", "before");
    expect(onMoveFolders).not.toHaveBeenCalled();
  });
});
