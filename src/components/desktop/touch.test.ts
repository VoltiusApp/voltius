import { describe, expect, it } from "vitest";
import {
  IDENTITY, PINCH_SLOP_PX, TAP_SLOP_PX, TWO_FINGER_TAP_MS, TouchGestures, clampView, panBy, viewBounds, zoomAt, type Gesture,
} from "./touch";

const twoDown = (g: TouchGestures, at = 0) => {
  g.down(1, 100, 100, at);
  g.down(2, 200, 100, at + 10);
};

describe("TouchGestures, one finger", () => {
  it("a tap is a left click where the finger landed", () => {
    const g = new TouchGestures();
    g.down(1, 50, 60, 0);
    g.move(1, 53, 62);
    expect(g.up(1, 53, 62, 100)).toEqual([{ t: "click", x: 50, y: 60, button: "left" }]);
  });

  it("two quick taps are two clicks", () => {
    const g = new TouchGestures();
    const clicks: Gesture[] = [];
    for (const at of [0, 120]) {
      g.down(1, 50, 50, at);
      clicks.push(...g.up(1, 50, 50, at + 50));
    }
    expect(clicks.map((c) => c.t)).toEqual(["click", "click"]);
  });

  it("a long press released in place is a right click", () => {
    const g = new TouchGestures();
    g.down(1, 50, 60, 0);
    expect(g.hold()).toEqual([{ t: "held" }]);
    expect(g.up(1, 50, 60, 600)).toEqual([{ t: "click", x: 50, y: 60, button: "right" }]);
  });

  it("a long press then a move drags from the press point", () => {
    const g = new TouchGestures();
    g.down(1, 50, 60, 0);
    g.hold();
    expect(g.move(1, 52, 61)).toEqual([]);
    expect(g.move(1, 80, 90)).toEqual([
      { t: "drag", phase: "start", x: 50, y: 60 },
      { t: "drag", phase: "move", x: 80, y: 90 },
    ]);
    expect(g.move(1, 90, 95)).toEqual([{ t: "drag", phase: "move", x: 90, y: 95 }]);
    expect(g.up(1, 90, 95, 900)).toEqual([{ t: "drag", phase: "end", x: 90, y: 95 }]);
  });

  it("a swipe pans by the finger's travel and never clicks", () => {
    const g = new TouchGestures();
    g.down(1, 50, 50, 0);
    expect(g.move(1, 50 + TAP_SLOP_PX + 5, 50)).toEqual([{ t: "pan", dx: TAP_SLOP_PX + 5, dy: 0 }]);
    expect(g.move(1, 70, 40)).toEqual([{ t: "pan", dx: 5, dy: -10 }]);
    expect(g.hold()).toEqual([]);
    expect(g.up(1, 70, 40, 100)).toEqual([]);
  });

  it("cancel during a drag ends the drag", () => {
    const g = new TouchGestures();
    g.down(1, 10, 10, 0);
    g.hold();
    g.move(1, 40, 40);
    expect(g.cancel()).toEqual([{ t: "drag", phase: "end", x: 40, y: 40 }]);
    expect(g.up(1, 40, 40, 900)).toEqual([]);
  });

  it("a second finger during a drag is ignored", () => {
    const g = new TouchGestures();
    g.down(1, 10, 10, 0);
    g.hold();
    g.move(1, 40, 40);
    g.down(2, 200, 200, 600);
    expect(g.move(2, 250, 250)).toEqual([]);
    expect(g.up(2, 250, 250, 700)).toEqual([]);
    expect(g.move(1, 50, 50)).toEqual([{ t: "drag", phase: "move", x: 50, y: 50 }]);
  });
});

describe("TouchGestures, two fingers", () => {
  it("a quick two-finger tap is a right click at the centroid", () => {
    const g = new TouchGestures();
    twoDown(g);
    expect(g.up(1, 100, 100, TWO_FINGER_TAP_MS - 50)).toEqual([{ t: "click", x: 150, y: 100, button: "right" }]);
    expect(g.up(2, 200, 100, TWO_FINGER_TAP_MS - 40)).toEqual([]);
  });

  it("a slow two-finger tap sends nothing", () => {
    const g = new TouchGestures();
    twoDown(g);
    expect(g.up(1, 100, 100, TWO_FINGER_TAP_MS + 100)).toEqual([]);
  });

  it("swiping up scrolls down at the centroid", () => {
    const g = new TouchGestures();
    twoDown(g);
    g.move(1, 100, 80);
    expect(g.move(2, 200, 80)).toEqual([{ t: "scroll", x: 150, y: 80, dx: 0, dy: 20 }]);
    g.move(1, 100, 70);
    expect(g.move(2, 200, 70)).toEqual([{ t: "scroll", x: 150, y: 70, dx: 0, dy: 5 }]);
  });

  it("spreading zooms by the spread ratio and pans with the centroid", () => {
    const g = new TouchGestures();
    twoDown(g);
    expect(g.move(2, 200 + PINCH_SLOP_PX + 6, 100)).toEqual([
      { t: "pan", dx: (PINCH_SLOP_PX + 6) / 2, dy: 0 },
      { t: "zoom", factor: (100 + PINCH_SLOP_PX + 6) / 100, x: 150 + (PINCH_SLOP_PX + 6) / 2, y: 100 },
    ]);
    const out = g.move(1, 100, 120);
    expect(out[0]).toEqual({ t: "pan", dx: 0, dy: 10 });
    expect(out[1]).toMatchObject({ t: "zoom", x: 150 + (PINCH_SLOP_PX + 6) / 2, y: 110 });
  });

  it("a third finger ends the gesture until every finger is up", () => {
    const g = new TouchGestures();
    twoDown(g);
    g.down(3, 300, 300, 20);
    expect(g.move(1, 100, 40)).toEqual([]);
    expect(g.up(1, 100, 40, 50)).toEqual([]);
    expect(g.up(2, 200, 100, 50)).toEqual([]);
    expect(g.up(3, 300, 300, 50)).toEqual([]);
    g.down(1, 10, 10, 1000);
    expect(g.up(1, 10, 10, 1050)).toEqual([{ t: "click", x: 10, y: 10, button: "left" }]);
  });
});

describe("view math", () => {
  const wide = viewBounds(400, 400, 1600, 800);

  it("letterboxes the image and allows zooming to 2 CSS px per remote px", () => {
    expect(wide.image).toEqual({ left: 0, top: 100, width: 400, height: 200 });
    expect(wide.maxZoom).toBe(8);
    expect(viewBounds(1000, 1000, 500, 500).maxZoom).toBe(4);
  });

  it("clamps zoom between 1 and the maximum", () => {
    expect(zoomAt(IDENTITY, 0.5, 200, 200, wide).zoom).toBe(1);
    expect(zoomAt(IDENTITY, 100, 200, 200, wide).zoom).toBe(8);
  });

  it("keeps the point under the fingers in place while zooming", () => {
    const v = zoomAt(IDENTITY, 2, 100, 200, wide);
    expect(v).toEqual({ zoom: 2, x: -100, y: -200 });
  });

  it("centres an axis smaller than the area and keeps a larger one covering it", () => {
    const v = clampView({ zoom: 1.5, x: 50, y: 0 }, wide);
    expect(v.x).toBeCloseTo(0);
    expect(v.y).toBe(-100);
    const far = panBy({ zoom: 2, x: 0, y: -200 }, -5000, 0, wide);
    expect(far.x).toBe(-400);
  });

  it("at zoom 1 the view never moves", () => {
    expect(panBy(IDENTITY, 120, -80, wide)).toEqual(IDENTITY);
  });
});
