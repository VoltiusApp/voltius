// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

type Handler = (event: { payload: Record<string, unknown> }) => void;

const h = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: Record<string, unknown> }) => void),
  pickLocalPaths: vi.fn(),
  pickLocalPath: vi.fn(),
  stagePickedFiles: vi.fn(),
  stageContentFiles: vi.fn(),
  appToast: vi.fn(),
  platform: null as string | null,
}));
vi.mock("@/lib/windowWebview", () => ({
  webviewOf: async () => ({
    onDragDropEvent: async (fn: Handler) => {
      h.handler = fn;
      return () => {
        h.handler = null;
      };
    },
  }),
}));
vi.mock("@/services/sftp", () => ({ pickLocalPaths: h.pickLocalPaths, pickLocalPath: h.pickLocalPath }));
vi.mock("@/services/uploads", () => ({
  stagePickedFiles: h.stagePickedFiles,
  stageContentFiles: h.stageContentFiles,
  fromWebviewFiles: (files: Iterable<File>) => [...files].map((f) => ({ uri: `webview-file:${f.name}`, name: f.name, size: f.size })),
}));
vi.mock("@/services/appToast", () => ({ appToast: h.appToast }));
vi.mock("@/services/backendErrors", () => ({ describeError: (e: unknown) => String(e) }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("@/utils/platform", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/utils/platform")>()), getPlatformSync: () => h.platform }));

import type { DesktopSession } from "@/services/remoteDesktop";
import { desktopDropSource, sendLocalFiles, useDesktopDrop, type DropSource } from "./useDesktopDrop";

const box = { left: 10, top: 20, width: 400, height: 300, right: 410, bottom: 320, x: 10, y: 20, toJSON: () => ({}) };

function setup(source: DropSource | null = "tauri", reason?: string, areaBox: Partial<typeof box> = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = 200;
  canvas.height = 100;
  canvas.getBoundingClientRect = () => box;
  const area = document.createElement("div");
  area.getBoundingClientRect = () => ({ ...box, left: 0, top: 0, x: 0, y: 0, ...areaBox });
  const desk = { offerFiles: vi.fn(async () => {}) };
  const canvasRef = { current: canvas };
  const areaRef = { current: area };
  const view = renderHook(() => useDesktopDrop(canvasRef, areaRef, desk as unknown as DesktopSession, source, reason));
  return { desk, view, area };
}

const emit = (payload: Record<string, unknown>) => act(() => h.handler?.({ payload }));

beforeEach(() => {
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
});

afterEach(() => {
  h.handler = null;
  h.pickLocalPaths.mockReset();
  h.pickLocalPath.mockReset();
  h.stagePickedFiles.mockReset();
  h.stageContentFiles.mockReset();
  h.appToast.mockReset();
  h.platform = null;
});

describe("useDesktopDrop", () => {
  it("pastes at the remote pixel under the drop in fit mode", async () => {
    const { desk } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "drop", paths: ["/a/x.txt"], position: { x: 210, y: 170 } });
    expect(desk.offerFiles).toHaveBeenCalledWith(["/a/x.txt"], { x: 100, y: 50 });
  });

  it("converts physical pixels with the device pixel ratio", async () => {
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    const { desk } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "drop", paths: ["/a/x.txt"], position: { x: 420, y: 340 } });
    expect(desk.offerFiles).toHaveBeenCalledWith(["/a/x.txt"], { x: 100, y: 50 });
  });

  it("ignores a drop outside the remote image", async () => {
    const { desk } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "drop", paths: ["/a/x.txt"], position: { x: 210, y: 30 } });
    await emit({ type: "drop", paths: ["/a/x.txt"], position: { x: 900, y: 900 } });
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });

  it("ignores a drop on the image outside the visible desktop area", async () => {
    const { desk } = setup("tauri", undefined, { width: 100, height: 100, right: 100, bottom: 100 });
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "drop", paths: ["/a/x.txt"], position: { x: 210, y: 170 } });
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });

  it("places the marker in the area box, unaffected by scrolling", async () => {
    const { view, area } = setup();
    area.scrollLeft = 40;
    area.scrollTop = 30;
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "enter", paths: ["/a"], position: { x: 210, y: 170 } });
    expect(view.result.current).toEqual({ count: 1, marker: { left: 210, top: 170 } });
  });

  it("does nothing when sending is disabled", async () => {
    const { desk } = setup("tauri", "View only");
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "drop", paths: ["/a/x.txt"], position: { x: 210, y: 170 } });
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });

  it("listens only while enabled", async () => {
    const { view } = setup(null);
    await act(async () => {});
    expect(h.handler).toBeNull();
    view.rerender();
    await act(async () => {});
    expect(h.handler).toBeNull();
  });

  it("hides the overlay when the drag leaves the desktop area", async () => {
    const { view } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "enter", paths: ["/a"], position: { x: 210, y: 170 } });
    expect(view.result.current).not.toBeNull();
    await emit({ type: "over", position: { x: 210, y: 900 } });
    expect(view.result.current).toBeNull();
  });

  it("has no count when the drag was already in flight", async () => {
    const { view } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "over", position: { x: 210, y: 170 } });
    expect(view.result.current).toEqual({ count: null, marker: { left: 210, top: 170 } });
  });

  it("reads the device pixel ratio for each event", async () => {
    const { desk } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    await emit({ type: "drop", paths: ["/a/x.txt"], position: { x: 420, y: 340 } });
    expect(desk.offerFiles).toHaveBeenCalledWith(["/a/x.txt"], { x: 100, y: 50 });
  });

  it("shows the marker over the image and clears it on leave", async () => {
    const { view } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "enter", paths: ["/a", "/b"], position: { x: 210, y: 170 } });
    expect(view.result.current).toEqual({ count: 2, marker: { left: 210, top: 170 } });
    await emit({ type: "over", position: { x: 210, y: 30 } });
    expect(view.result.current).toEqual({ count: 2, marker: null });
    await emit({ type: "leave" });
    expect(view.result.current).toBeNull();
  });
});

type Item = { kind: string; getAsFile: () => File | null; webkitGetAsEntry: () => { isDirectory: boolean } };

const fileItem = (file: File): Item => ({ kind: "file", getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: false }) });
const folderItem = (): Item => ({ kind: "file", getAsFile: () => null, webkitGetAsEntry: () => ({ isDirectory: true }) });

function html5(type: string, x: number, y: number, items: Item[] = [], files: File[] = []) {
  const e = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], items, files } });
  Object.defineProperty(e, "clientX", { value: x });
  Object.defineProperty(e, "clientY", { value: y });
  act(() => {
    window.dispatchEvent(e);
  });
  return e;
}

describe("desktopDropSource", () => {
  it("uses WebView drops on iOS, Tauri drops on desktop, and nothing on Android phones", () => {
    expect(desktopDropSource("ios", true)).toBe("webview");
    expect(desktopDropSource("ios", false)).toBe("webview");
    expect(desktopDropSource("android", true)).toBeNull();
    expect(desktopDropSource("linux", false)).toBe("tauri");
    expect(desktopDropSource("windows", false)).toBe("tauri");
  });
});

describe("useDesktopDrop on iOS", () => {
  const pdf = new File(["hello"], "a.pdf");

  it("stages files dropped from the Files app and pastes them at the drop point", async () => {
    const release = vi.fn(async () => {});
    h.stageContentFiles.mockResolvedValue({ paths: ["/cache/voltius-uploads/t1/a.pdf"], release });
    const { desk, view } = setup("webview");
    const over = html5("dragover", 210, 170, [fileItem(pdf)]);
    expect(over.defaultPrevented).toBe(true);
    expect(view.result.current).toEqual({ count: 1, marker: { left: 210, top: 170 } });
    const drop = html5("drop", 210, 170, [fileItem(pdf)], [pdf]);
    expect(drop.defaultPrevented).toBe(true);
    expect(view.result.current).toBeNull();
    expect(h.stageContentFiles).toHaveBeenCalledExactlyOnceWith([{ uri: "webview-file:a.pdf", name: "a.pdf", size: 5 }]);
    await waitFor(() => expect(desk.offerFiles).toHaveBeenCalledExactlyOnceWith(["/cache/voltius-uploads/t1/a.pdf"], { x: 100, y: 50 }, release));
    expect(h.handler).toBeNull();
  });

  it("does nothing with a drop outside the visible desktop area", async () => {
    const { desk, view } = setup("webview", undefined, { width: 100, height: 100, right: 100, bottom: 100 });
    html5("dragover", 210, 170, [fileItem(pdf)]);
    expect(view.result.current).toBeNull();
    html5("drop", 210, 170, [fileItem(pdf)], [pdf]);
    html5("drop", 900, 900, [fileItem(pdf)], [pdf]);
    await act(async () => {});
    expect(h.stageContentFiles).not.toHaveBeenCalled();
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });

  it("shows the overlay but sends nothing when file copy is unavailable", async () => {
    const { desk, view } = setup("webview", "VNC has no file transfer");
    html5("dragover", 210, 170, [fileItem(pdf)]);
    expect(view.result.current).toEqual({ count: 1, marker: { left: 210, top: 170 } });
    html5("drop", 210, 170, [fileItem(pdf)], [pdf]);
    await act(async () => {});
    expect(h.stageContentFiles).not.toHaveBeenCalled();
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });

  it("leaves folders out and says why", async () => {
    h.stageContentFiles.mockResolvedValue({ paths: ["/cache/a.pdf"], release: async () => {} });
    const { desk } = setup("webview");
    html5("drop", 210, 170, [folderItem(), fileItem(pdf)]);
    expect(h.appToast).toHaveBeenCalledExactlyOnceWith("warning", "desktop.files.phoneFilesOnly");
    expect(h.stageContentFiles).toHaveBeenCalledExactlyOnceWith([{ uri: "webview-file:a.pdf", name: "a.pdf", size: 5 }]);
    await waitFor(() => expect(desk.offerFiles).toHaveBeenCalledOnce());
  });

  it("offers nothing when only folders are dropped", async () => {
    const { desk } = setup("webview");
    html5("drop", 210, 170, [folderItem()]);
    await act(async () => {});
    expect(h.appToast).toHaveBeenCalledExactlyOnceWith("warning", "desktop.files.phoneFilesOnly");
    expect(h.stageContentFiles).not.toHaveBeenCalled();
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });

  it("shows a staging failure and offers nothing", async () => {
    h.stageContentFiles.mockRejectedValue(new Error("No space left on device"));
    const { desk } = setup("webview");
    html5("drop", 210, 170, [fileItem(pdf)], [pdf]);
    await waitFor(() => expect(h.appToast).toHaveBeenCalledExactlyOnceWith("error", "Error: No space left on device"));
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });

  it("clears the overlay when the drag leaves the window", () => {
    const { view } = setup("webview");
    html5("dragover", 210, 170, [fileItem(pdf)]);
    expect(view.result.current).not.toBeNull();
    html5("dragleave", 0, 0);
    expect(view.result.current).toBeNull();
  });
});

describe("useDesktopDrop with Tauri drops", () => {
  it("leaves WebView file drops alone", async () => {
    const { desk, view } = setup("tauri");
    await waitFor(() => expect(h.handler).not.toBeNull());
    const pdf = new File(["hello"], "a.pdf");
    const over = html5("dragover", 210, 170, [fileItem(pdf)]);
    const drop = html5("drop", 210, 170, [fileItem(pdf)], [pdf]);
    await act(async () => {});
    expect(over.defaultPrevented).toBe(false);
    expect(drop.defaultPrevented).toBe(false);
    expect(view.result.current).toBeNull();
    expect(h.stageContentFiles).not.toHaveBeenCalled();
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });
});

describe("sendLocalFiles", () => {
  it("offers the picked files without a paste point", async () => {
    h.pickLocalPaths.mockResolvedValue(["/a", "/b"]);
    const desk = { offerFiles: vi.fn(async () => {}) };
    await sendLocalFiles(desk as unknown as DesktopSession);
    expect(desk.offerFiles).toHaveBeenCalledWith(["/a", "/b"], undefined, undefined);
  });

  it("on a phone offers the picked files staged to local paths, with their release", async () => {
    h.platform = "android";
    const release = vi.fn(async () => {});
    h.stagePickedFiles.mockResolvedValue({ paths: ["/cache/voltius-uploads/t1/a.pdf"], release });
    const desk = { id: "s1", offerFiles: vi.fn(async () => {}) };
    await sendLocalFiles(desk as unknown as DesktopSession);
    expect(h.pickLocalPaths).not.toHaveBeenCalled();
    expect(h.stagePickedFiles).toHaveBeenCalledOnce();
    expect(desk.offerFiles).toHaveBeenCalledExactlyOnceWith(["/cache/voltius-uploads/t1/a.pdf"], undefined, release);
  });

  it("on a phone a staging failure is shown and nothing is offered", async () => {
    h.platform = "ios";
    h.stagePickedFiles.mockRejectedValue(new Error("No space left on device"));
    const desk = { id: "s1", offerFiles: vi.fn(async () => {}) };
    await sendLocalFiles(desk as unknown as DesktopSession);
    expect(desk.offerFiles).not.toHaveBeenCalled();
    expect(h.appToast).toHaveBeenCalledExactlyOnceWith("error", "Error: No space left on device");
  });

  it("sends a picked folder, and nothing when the folder picker is cancelled", async () => {
    h.pickLocalPath.mockResolvedValueOnce("/home/a/d").mockResolvedValueOnce(null);
    const desk = { offerFiles: vi.fn(async (_paths: string[], _at?: unknown, _release?: unknown) => {}) };
    await sendLocalFiles(desk as unknown as DesktopSession, true);
    await sendLocalFiles(desk as unknown as DesktopSession, true);
    expect(h.pickLocalPath).toHaveBeenCalledWith({ directory: true });
    expect(desk.offerFiles.mock.calls.map(([paths]) => paths)).toEqual([["/home/a/d"], []]);
  });
});
