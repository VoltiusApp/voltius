export const TAP_SLOP_PX = 10;
export const HOLD_MS = 450;
export const TWO_FINGER_TAP_MS = 300;
export const PINCH_SLOP_PX = 24;

export type Gesture =
  | { t: "click"; x: number; y: number; button: "left" | "right" }
  | { t: "drag"; phase: "start" | "move" | "end"; x: number; y: number }
  | { t: "pan"; dx: number; dy: number }
  | { t: "scroll"; x: number; y: number; dx: number; dy: number }
  | { t: "zoom"; factor: number; x: number; y: number }
  | { t: "held" };

interface Point { x: number; y: number }

type Phase =
  | { k: "idle" }
  | { k: "one"; mode: "pending" | "panning" | "held" | "dragging"; id: number; start: Point; last: Point; at: number }
  | { k: "two"; mode: "undecided" | "scrolling" | "pinching"; a: number; b: number; at: number; start: Point; spread: number; last: Point; lastSpread: number }
  | { k: "done" };

const distance = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y);
const centroid = (p: Point, q: Point): Point => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });

export class TouchGestures {
  private points = new Map<number, Point>();
  private phase: Phase = { k: "idle" };

  down(id: number, x: number, y: number, now: number): Gesture[] {
    this.points.set(id, { x, y });
    const p = this.phase;
    if (p.k === "idle") {
      this.phase = { k: "one", mode: "pending", id, start: { x, y }, last: { x, y }, at: now };
    } else if (p.k === "one" && p.mode !== "dragging") {
      const first = this.points.get(p.id) ?? p.last;
      const start = centroid(first, { x, y });
      const spread = distance(first, { x, y });
      this.phase = { k: "two", mode: "undecided", a: p.id, b: id, at: p.at, start, spread, last: start, lastSpread: spread };
    } else if (p.k === "two") {
      this.phase = { k: "done" };
    }
    return [];
  }

  move(id: number, x: number, y: number): Gesture[] {
    if (!this.points.has(id)) return [];
    this.points.set(id, { x, y });
    const p = this.phase;
    if (p.k === "one" && p.id === id) return this.moveOne(p, { x, y });
    if (p.k === "two" && (p.a === id || p.b === id)) return this.moveTwo(p);
    return [];
  }

  up(id: number, x: number, y: number, now: number): Gesture[] {
    if (!this.points.delete(id)) return [];
    const p = this.phase;
    const out: Gesture[] = [];
    if (p.k === "one" && p.id === id) {
      if (p.mode === "pending") out.push({ t: "click", ...p.start, button: "left" });
      else if (p.mode === "held") out.push({ t: "click", ...p.start, button: "right" });
      else if (p.mode === "dragging") out.push({ t: "drag", phase: "end", x, y });
      this.phase = { k: "done" };
    } else if (p.k === "two" && (p.a === id || p.b === id)) {
      if (p.mode === "undecided" && now - p.at <= TWO_FINGER_TAP_MS) out.push({ t: "click", ...p.start, button: "right" });
      this.phase = { k: "done" };
    }
    if (!this.points.size) this.phase = { k: "idle" };
    return out;
  }

  cancel(): Gesture[] {
    const p = this.phase;
    this.points.clear();
    this.phase = { k: "idle" };
    return p.k === "one" && p.mode === "dragging" ? [{ t: "drag", phase: "end", ...p.last }] : [];
  }

  /** The hold timer fired: a still single finger becomes a long press. */
  hold(): Gesture[] {
    const p = this.phase;
    if (p.k !== "one" || p.mode !== "pending") return [];
    p.mode = "held";
    return [{ t: "held" }];
  }

  private moveOne(p: Extract<Phase, { k: "one" }>, to: Point): Gesture[] {
    const out: Gesture[] = [];
    const far = distance(p.start, to) > TAP_SLOP_PX;
    if (p.mode === "pending" && far) p.mode = "panning";
    else if (p.mode === "held" && far) {
      p.mode = "dragging";
      out.push({ t: "drag", phase: "start", ...p.start });
    }
    if (p.mode === "panning") out.push({ t: "pan", dx: to.x - p.last.x, dy: to.y - p.last.y });
    else if (p.mode === "dragging") out.push({ t: "drag", phase: "move", ...to });
    p.last = to;
    return out;
  }

  private moveTwo(p: Extract<Phase, { k: "two" }>): Gesture[] {
    const a = this.points.get(p.a), b = this.points.get(p.b);
    if (!a || !b) return [];
    const c = centroid(a, b);
    const spread = distance(a, b);
    if (p.mode === "undecided") {
      if (Math.abs(spread - p.spread) > PINCH_SLOP_PX) p.mode = "pinching";
      else if (distance(c, p.start) > TAP_SLOP_PX) p.mode = "scrolling";
      else return [];
    }
    const out: Gesture[] = p.mode === "pinching"
      ? [{ t: "pan", dx: c.x - p.last.x, dy: c.y - p.last.y }, { t: "zoom", factor: spread / (p.lastSpread || spread || 1), ...c }]
      : [{ t: "scroll", ...c, dx: p.last.x - c.x, dy: p.last.y - c.y }];
    p.last = c;
    p.lastSpread = spread;
    return out;
  }
}

export interface View { zoom: number; x: number; y: number }

export interface ViewBounds {
  width: number;
  height: number;
  image: { left: number; top: number; width: number; height: number };
  maxZoom: number;
}

export const IDENTITY: View = { zoom: 1, x: 0, y: 0 };

export function viewBounds(width: number, height: number, remoteWidth: number, remoteHeight: number): ViewBounds {
  const fit = remoteWidth > 0 && remoteHeight > 0 ? Math.min(width / remoteWidth, height / remoteHeight) : 1;
  const w = remoteWidth * fit, h = remoteHeight * fit;
  return {
    width, height,
    image: { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h },
    maxZoom: fit > 0 ? Math.max(4, 2 / fit) : 4,
  };
}

function clampAxis(offset: number, zoom: number, area: number, start: number, size: number): number {
  const extent = size * zoom;
  if (extent <= area) return (area - extent) / 2 - start * zoom;
  return Math.min(-start * zoom, Math.max(area - (start + size) * zoom, offset));
}

export function clampView(view: View, b: ViewBounds): View {
  const zoom = Math.min(Math.max(view.zoom, 1), b.maxZoom);
  return {
    zoom,
    x: clampAxis(view.x, zoom, b.width, b.image.left, b.image.width),
    y: clampAxis(view.y, zoom, b.height, b.image.top, b.image.height),
  };
}

export function zoomAt(view: View, factor: number, cx: number, cy: number, b: ViewBounds): View {
  const zoom = Math.min(Math.max(view.zoom * factor, 1), b.maxZoom);
  const f = zoom / view.zoom;
  return clampView({ zoom, x: cx - (cx - view.x) * f, y: cy - (cy - view.y) * f }, b);
}

export const panBy = (view: View, dx: number, dy: number, b: ViewBounds): View => clampView({ ...view, x: view.x + dx, y: view.y + dy }, b);
