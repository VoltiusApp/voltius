// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { tauriDropPoint } from "./tauriDropPoint";

afterEach(() => {
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
});

describe("tauriDropPoint", () => {
  it("scales Win32 physical pixels by devicePixelRatio on Windows", () => {
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    expect(tauriDropPoint({ x: 420, y: 340 }, document, "windows")).toEqual({ x: 210, y: 170 });
  });

  it("keeps GTK and AppKit logical coordinates unscaled on Linux and macOS HiDPI", () => {
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    expect(tauriDropPoint({ x: 420, y: 340 }, document, "linux")).toEqual({ x: 420, y: 340 });
    expect(tauriDropPoint({ x: 420, y: 340 }, document, "macos")).toEqual({ x: 420, y: 340 });
  });
});
