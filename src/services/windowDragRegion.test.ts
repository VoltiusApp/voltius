// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { bindWindowDragRegions } from "./windowDragRegion";

const native = { startDragging: vi.fn(async () => {}), toggleMaximize: vi.fn(async () => {}) };
let unbind: () => void;
let late: Mock<(e: MouseEvent) => void>;

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = `
    <div id="bar" data-tauri-drag-region="deep">
      <span id="title">Voltius</span>
      <button id="button">+</button>
      <span id="blocked" data-tauri-drag-region="false"><i id="inside"></i></span>
    </div>
    <div id="outside"></div>`;
  unbind = bindWindowDragRegions(document, async () => native);
  late = vi.fn<(e: MouseEvent) => void>();
  document.addEventListener("mousedown", late);
});
afterEach(() => {
  unbind();
  document.removeEventListener("mousedown", late);
});

const press = (id: string, detail = 1) =>
  document.getElementById(id)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail }));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("bindWindowDragRegions", () => {
  it("drags the window from anywhere in a deep region and keeps the press from the webview's own drag script", async () => {
    press("title");
    await settle();
    expect(native.startDragging).toHaveBeenCalledOnce();
    expect(late).not.toHaveBeenCalled();
  });

  it("toggles maximize on a double click", async () => {
    press("title", 2);
    await settle();
    expect(native.toggleMaximize).toHaveBeenCalledOnce();
    expect(native.startDragging).not.toHaveBeenCalled();
  });

  it("leaves buttons, opted-out areas and the rest of the window alone", async () => {
    for (const id of ["button", "inside", "outside"]) press(id);
    await settle();
    expect(native.startDragging).not.toHaveBeenCalled();
    expect(late).toHaveBeenCalledTimes(3);
  });
});
