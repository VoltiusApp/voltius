import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, within } from "@testing-library/react";
import { useStatusBarStore } from "@/stores/statusBarStore";
import { clampRightPanelWidth, RIGHT_PANEL_WIDTH, useUIStore } from "@/stores/uiStore";
import { SidePanelColumn, type SidePanelResize } from "./SidePanelColumn";

const COLUMN = 316;
const CARD = 300;

const setUiScale = (uiScale: number) => useUIStore.setState({ uiScale });

function mockPanelRects(view: Window & typeof globalThis) {
  vi.spyOn(view.HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const layoutWidth = this.dataset.testid === "panel" ? COLUMN : this.dataset.testid === "panel-card" ? CARD : 0;
    // The UI scale's CSS transform grows rects, not layout widths.
    const width = layoutWidth * useUIStore.getState().uiScale;
    return { width, height: 0, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 0, toJSON: () => ({}) } as DOMRect;
  });
}

function renderPanel(side: "left" | "right", onChange = vi.fn(), container?: HTMLElement) {
  const resize: SidePanelResize = { min: 300, max: 560, defaultWidth: 300, onChange, label: "Resize" };
  render(
    <SidePanelColumn open side={side} columnWidth={COLUMN} cardWidth={`${CARD}px`} resize={resize} testId="panel">
      <div />
    </SidePanelColumn>,
    container && { container },
  );
  return { onChange, handle: within(container ?? document.body).getByTestId("panel-resize") };
}

function drag(handle: HTMLElement, fromX: number, toX: number) {
  fireEvent.pointerDown(handle, { button: 0, clientX: fromX, pointerId: 1 });
  fireEvent.pointerMove(handle, { clientX: toX, pointerId: 1 });
  fireEvent.pointerUp(handle, { clientX: toX, pointerId: 1 });
}

beforeEach(() => {
  useStatusBarStore.setState({ mountedCount: 0 });
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(1600);
  mockPanelRects(window);
});

afterEach(() => {
  cleanup();
  setUiScale(1);
  vi.restoreAllMocks();
});

describe("SidePanelColumn resize", () => {
  it("grows a right panel when its left edge is dragged left", () => {
    const { onChange, handle } = renderPanel("right");
    drag(handle, 1000, 880);
    expect(onChange).toHaveBeenLastCalledWith(420);
  });

  it("grows a left panel when its right edge is dragged right", () => {
    const { onChange, handle } = renderPanel("left");
    drag(handle, 300, 380);
    expect(onChange).toHaveBeenLastCalledWith(380);
  });

  it("clamps to the bounds and to half the window", () => {
    const { onChange, handle } = renderPanel("right");
    drag(handle, 1000, 1200);
    expect(onChange).toHaveBeenLastCalledWith(300);
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(900);
    drag(handle, 1000, 200);
    expect(onChange).toHaveBeenLastCalledWith(900 / 2 - (COLUMN - CARD));
  });

  it("resets on double-click and steps with the arrow keys", () => {
    const { onChange, handle } = renderPanel("right");
    fireEvent.doubleClick(handle);
    expect(onChange).toHaveBeenLastCalledWith(300);
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith(316);
  });

  it.each([0.75, 1.25, 1.5])("keeps the edge under the pointer at a UI scale of %s", (scale) => {
    setUiScale(scale);
    const { onChange, handle } = renderPanel("right");
    drag(handle, 1000, 1000 - 100 * scale);
    expect(onChange).toHaveBeenLastCalledWith(400);
  });

  it.each([0.75, 1.25])("steps from the layout width at a UI scale of %s", (scale) => {
    setUiScale(scale);
    const { onChange, handle } = renderPanel("right");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith(316);
  });

  it("measures the gutter in layout pixels when clamping to half the window", () => {
    setUiScale(1.25);
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(900);
    const { onChange, handle } = renderPanel("right");
    drag(handle, 1000, 200);
    expect(onChange).toHaveBeenLastCalledWith(900 / 2 - (COLUMN - CARD));
  });

  it("clamps to half of the window the panel is shown in", () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    const popup = frame.contentWindow as Window & typeof globalThis;
    vi.spyOn(popup, "innerWidth", "get").mockReturnValue(900);
    mockPanelRects(popup);
    const { onChange, handle } = renderPanel("right", vi.fn(), popup.document.body);
    drag(handle, 1000, 200);
    expect(onChange).toHaveBeenLastCalledWith(900 / 2 - (COLUMN - CARD));
    cleanup();
    frame.remove();
  });

  it("ignores moves after the pointer is released and non-primary buttons", () => {
    const { onChange, handle } = renderPanel("right");
    fireEvent.pointerDown(handle, { button: 2, clientX: 1000, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 800, pointerId: 1 });
    drag(handle, 1000, 950);
    fireEvent.pointerMove(handle, { clientX: 700, pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(document.body.style.cursor).toBe("");
  });
});

describe("right panel width", () => {
  it("clamps stored widths into the allowed range", () => {
    expect(clampRightPanelWidth(100)).toBe(RIGHT_PANEL_WIDTH.min);
    expect(clampRightPanelWidth(9999)).toBe(RIGHT_PANEL_WIDTH.max);
    expect(clampRightPanelWidth(Number.NaN)).toBe(RIGHT_PANEL_WIDTH.default);
    useUIStore.getState().setRightPanelWidth(421.6);
    expect(useUIStore.getState().rightPanelWidth).toBe(422);
  });
});
