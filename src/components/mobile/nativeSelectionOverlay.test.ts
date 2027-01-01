// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { autoscrollRate, autoscrollStep, edgeLine, firstSelectedCell, hasTextAt, segmentsForLine, splitScroll, textBetween, type LineLike } from "./nativeSelectionCore";
import { boundaryFromDom, createNativeSelection, renderLine, type NativeSelection, type OverlayTerm } from "./nativeSelectionOverlay";

type Cell = { ch: string; w: number };

function lineOf(cells: Cell[], isWrapped = false): LineLike {
  return {
    isWrapped,
    length: cells.length,
    getCell: (x) => (cells[x] ? { getChars: () => cells[x].ch, getWidth: () => cells[x].w } : undefined),
    translateToString: (trimRight, start = 0, end = cells.length) => {
      const s = cells.slice(start, end).map((c) => (c.w === 0 ? "" : c.ch || " ")).join("");
      return trimRight ? s.replace(/\s+$/, "") : s;
    },
  };
}

const ascii = (s: string, width = s.length) =>
  [...s.padEnd(width)].map((ch) => ({ ch: ch === " " ? "" : ch, w: 1 }));

const uniform = (ch: string) => ch !== "→";

describe("segmentsForLine", () => {
  test("one run of uniform cells padded to the terminal width", () => {
    expect(segmentsForLine(lineOf(ascii("ls -la", 8)), uniform, 10)).toEqual([{ col: 0, text: "ls -la    " }]);
  });

  test("wide and odd-advance glyphs get their own pinned segment", () => {
    const cells = [{ ch: "a", w: 1 }, { ch: "世", w: 2 }, { ch: "", w: 0 }, { ch: "→", w: 1 }, { ch: "b", w: 1 }];
    expect(segmentsForLine(lineOf(cells), uniform, 6)).toEqual([
      { col: 0, text: "a" },
      { col: 1, text: "世", width: 2 },
      { col: 3, text: "→", width: 1 },
      { col: 4, text: "b " },
    ]);
  });

  test("blank and missing rows still hit text across the full width", () => {
    expect(segmentsForLine(lineOf(ascii("", 5)), uniform, 3)).toEqual([{ col: 0, text: "   " }]);
    expect(segmentsForLine(undefined, uniform, 3)).toEqual([{ col: 0, text: "   " }]);
  });
});

describe("hasTextAt", () => {
  test("glyphs hit, padding and missing cells do not", () => {
    const line = lineOf(ascii("ab  c", 8));
    expect([0, 1, 2, 3, 4, 5, 9].map((c) => hasTextAt(line, c))).toEqual([true, true, false, false, true, false, false]);
    expect(hasTextAt(undefined, 0)).toBe(false);
  });

  test("both halves of a wide glyph hit", () => {
    const line = lineOf([{ ch: "中", w: 2 }, { ch: "", w: 0 }, { ch: "", w: 1 }]);
    expect([0, 1, 2].map((c) => hasTextAt(line, c))).toEqual([true, true, false]);
  });
});

describe("textBetween", () => {
  const lines = [lineOf(ascii("first line", 12)), lineOf(ascii("long comman", 11)), lineOf(ascii("d here", 11), true), lineOf(ascii("last", 11))];
  const get = (i: number) => lines[i];

  test("single line slice", () => {
    expect(textBetween(get, { line: 0, col: 6 }, { line: 0, col: 10 })).toBe("line");
  });

  test("hard line breaks become newlines with trailing blanks trimmed", () => {
    expect(textBetween(get, { line: 0, col: 0 }, { line: 1, col: 4 })).toBe("first line\nlong");
  });

  test("soft-wrapped rows join without a newline", () => {
    expect(textBetween(get, { line: 1, col: 5 }, { line: 2, col: 1 })).toBe("command");
  });

  test("selection running past a wrapped row into the next line", () => {
    expect(textBetween(get, { line: 2, col: 2 }, { line: 3, col: 4 })).toBe("here\nlast");
  });
});

describe("boundaryFromDom", () => {
  const root = document.createElement("div");
  root.append(
    renderLine(document, 40, lineOf(ascii("ab", 4)), uniform, 5, 8, 16),
    renderLine(document, 41, lineOf([{ ch: "x", w: 1 }, { ch: "世", w: 2 }, { ch: "", w: 0 }, { ch: "y", w: 1 }]), uniform, 5, 8, 16),
    renderLine(document, 42, lineOf(ascii("", 4)), uniform, 5, 8, 16),
  );
  const [l40, l41, l42] = Array.from(root.children) as HTMLElement[];

  test("text offset inside a run maps to its column", () => {
    expect(boundaryFromDom(root, l40.firstChild!.firstChild!, 1)).toEqual({ line: 40, col: 1 });
  });

  test("offset after a wide glyph lands past both of its cells", () => {
    const wide = l41.children[1].firstChild!;
    expect(boundaryFromDom(root, wide, 0)).toEqual({ line: 41, col: 1 });
    expect(boundaryFromDom(root, wide, 1)).toEqual({ line: 41, col: 3 });
    expect(boundaryFromDom(root, l41.children[2].firstChild!, 1)).toEqual({ line: 41, col: 4 });
  });

  test("line element offsets map to segment starts or the line end", () => {
    expect(boundaryFromDom(root, l41, 2)).toEqual({ line: 41, col: 3 });
    expect(boundaryFromDom(root, l40, 1)).toEqual({ line: 40, col: 5 });
    expect(boundaryFromDom(root, l42, 0)).toEqual({ line: 42, col: 0 });
  });

  test("root offsets map to line starts and the final line end", () => {
    expect(boundaryFromDom(root, root, 1)).toEqual({ line: 41, col: 0 });
    expect(boundaryFromDom(root, root, 3)).toEqual({ line: 42, col: 5 });
  });

  test("nodes outside the overlay are rejected", () => {
    expect(boundaryFromDom(root, document.createElement("span"), 0)).toBeNull();
  });
});

describe("scroll sync", () => {
  test("splitScroll keeps the canvas on whole rows and returns the sub-row shift", () => {
    expect(splitScroll(0, 16)).toEqual({ line: 0, frac: 0 });
    expect(splitScroll(40, 16)).toEqual({ line: 2, frac: 8 });
    expect(splitScroll(48, 16)).toEqual({ line: 3, frac: 0 });
  });

  test("edgeLine picks the fully visible top or bottom row", () => {
    expect(edgeLine(0, 160, 16, 100, 2000, "up")).toBe(100);
    expect(edgeLine(0, 160, 16, 100, 2000, "down")).toBe(109);
    expect(edgeLine(40, 160, 16, 100, 2000, "up")).toBe(103);
    expect(edgeLine(40, 160, 16, 100, 2000, "down")).toBe(111);
  });

  test("edgeLine stays inside the rendered window", () => {
    expect(edgeLine(0, 160, 16, 100, 105, "down")).toBe(104);
    expect(edgeLine(-30, 160, 16, 100, 2000, "up")).toBe(100);
  });
});


describe("autoscrollRate", () => {
  test("idle away from the edges", () => {
    expect(autoscrollRate(200, 100, 420, 16)).toBe(0);
  });

  test("starts one row inside each edge and speeds up past it", () => {
    expect(autoscrollRate(110, 100, 420, 16)).toBeLessThan(0);
    expect(autoscrollRate(410, 100, 420, 16)).toBeGreaterThan(0);
    expect(Math.abs(autoscrollRate(20, 100, 420, 16))).toBeGreaterThan(Math.abs(autoscrollRate(110, 100, 420, 16)));
  });

  test("caps the speed far outside", () => {
    expect(autoscrollRate(5000, 100, 420, 16)).toBe(60);
    expect(autoscrollRate(-5000, 100, 420, 16)).toBe(-60);
  });
});

describe("autoscrollStep", () => {
  // Rows of 16px, a 10-row window rendered from line 100.
  test("passes the step through while the leading end stays on screen", () => {
    expect(autoscrollStep(8, 0, 160, 16, 100, 100, 109)).toBe(8);
    expect(autoscrollStep(-8, 160, 160, 16, 100, 105, 120)).toBe(-8);
  });

  test("scrolling down stops with the lower end on the top row", () => {
    expect(autoscrollStep(8, 156, 160, 16, 100, 95, 110)).toBe(4);
    expect(autoscrollStep(8, 160, 160, 16, 100, 95, 110)).toBe(0);
  });

  test("scrolling up stops with the upper end on the bottom row", () => {
    expect(autoscrollStep(-8, 20, 160, 16, 100, 110, 130)).toBe(-4);
    expect(autoscrollStep(-8, 16, 160, 16, 100, 110, 130)).toBe(0);
  });

  test("never scrolls backwards when the end is already past the edge", () => {
    expect(autoscrollStep(8, 400, 160, 16, 100, 95, 110)).toBe(0);
    expect(autoscrollStep(-8, 0, 160, 16, 100, 110, 130)).toBe(0);
  });
});

describe("firstSelectedCell", () => {
  test("is the selection start while that row is visible, whichever end was dragged", () => {
    expect(firstSelectedCell({ line: 12, col: 3 }, { line: 20, col: 1 }, 10, 80)).toEqual({ line: 12, col: 3 });
    expect(firstSelectedCell({ line: 20, col: 1 }, { line: 12, col: 3 }, 10, 80)).toEqual({ line: 12, col: 3 });
  });

  test("moves to the top visible row once the start has scrolled away", () => {
    expect(firstSelectedCell({ line: 2, col: 30 }, { line: 20, col: 1 }, 10, 80)).toEqual({ line: 10, col: 0 });
  });

  test("skips a start that sits after the last column", () => {
    expect(firstSelectedCell({ line: 12, col: 80 }, { line: 13, col: 4 }, 10, 80)).toEqual({ line: 13, col: 0 });
  });
});

describe("Copy menu anchor", () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });
  afterEach(() => { document.body.replaceChildren(); });

  function start(anchorMenu: boolean, longPress: (sel: NativeSelection) => void = () => {}) {
    const field = document.createElement("textarea");
    const host = document.createElement("div");
    const screen = document.createElement("div");
    screen.getBoundingClientRect = () => ({ left: 0, top: 0, width: 80, height: 160 } as DOMRect);
    screen.append(field);
    document.body.append(screen, host);
    field.focus();
    const term: OverlayTerm = {
      rows: () => 10, cols: () => 10, viewportTop: () => 0, bufferLength: () => 40,
      line: () => lineOf(ascii("0123456789")), font: () => ({ family: "monospace", size: 12 }),
      screenEl: () => screen, scrollToLine() {},
    };
    const sel = createNativeSelection(host, () => term, undefined, anchorMenu);
    sel.arm();
    longPress(sel);
    const row = host.querySelector('[data-line="2"] [data-col]')!.firstChild!;
    const select = (to: number) => {
      document.getSelection()!.setBaseAndExtent(row, 1, row, to);
      document.dispatchEvent(new Event("selectionchange"));
    };
    select(4);
    return { field, host, sel, select, anchor: () => host.querySelector("[data-selection-menu-anchor]") };
  }

  test("holds the focus during a selection and gives it back afterwards", () => {
    const { field, sel, anchor } = start(true);
    expect(sel.isSelecting()).toBe(true);
    expect(document.activeElement).toBe(anchor());
    document.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(anchor()).toBeNull();
    expect(document.activeElement).toBe(field);
    sel.dispose();
  });

  test("gives the focus back to the terminal when the long press had already taken it away", () => {
    const { field, sel, anchor } = start(true, () => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(anchor());
    document.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(document.activeElement).toBe(field);
    sel.dispose();
  });

  test("gives the focus back to the terminal when a tap took it before the selection ended", () => {
    const { field, sel, anchor } = start(true);
    (anchor() as HTMLElement).blur();
    document.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(document.activeElement).toBe(field);
    sel.dispose();
  });

  test("forgets the terminal once another field has the focus", () => {
    const { field, sel } = start(true, (overlay) => {
      const other = document.createElement("input");
      document.body.append(other);
      other.focus();
      overlay.disarm();
      overlay.arm();
      other.blur();
    });
    document.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(document.activeElement).not.toBe(field);
    sel.dispose();
  });

  test("takes the focus again when it was lost during the selection, but not from another field", () => {
    const { sel, select, anchor } = start(true);
    (anchor() as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    select(5);
    expect(document.activeElement).toBe(anchor());
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    select(6);
    expect(document.activeElement).toBe(other);
    sel.dispose();
  });

  test("leaves the focus alone where it is not asked for", () => {
    const { field, sel, anchor } = start(false);
    expect(sel.isSelecting()).toBe(true);
    expect(anchor()).toBeNull();
    expect(document.activeElement).toBe(field);
    sel.dispose();
  });
});
