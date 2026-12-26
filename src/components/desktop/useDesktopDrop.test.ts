// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

type Handler = (event: { payload: Record<string, unknown> }) => void;

const h = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: Record<string, unknown> }) => void),
  pickLocalPaths: vi.fn(),
  pickLocalPath: vi.fn(),
  uploadPick: vi.fn(),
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
  uploadPick: h.uploadPick,
  fromWebviewFiles: (files: Iterable<File>) => [...files].map((f) => ({ uri: `webview-file:${f.name}`, name: f.name, size: f.size })),
  fromWebviewFolder: (name: string, files: { file: File }[]) => ({ uri: `webview-file:${name}`, name, size: files.reduce((n, { file }) => n + file.size, 0), isDir: true }),
}));
vi.mock("@/services/appToast", () => ({ appToast: h.appToast }));
vi.mock("@/services/backendErrors", () => ({ describeError: (e: unknown) => String(e) }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("@/utils/platform", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/utils/platform")>()), getPlatformSync: () => h.platform }));

import type { DesktopSession } from "@/services/remoteDesktop";
import { fakeFileDrag, fileItem, folderEntry, folderItem, type FakeItem } from "@/components/shared/webviewFileDrop.testing";
import { desktopDropSource, sendLocalFiles, useDesktopDrop, type DesktopDropSource } from "./useDesktopDrop";

const box = { left: 10, top: 20, width: 400, height: 300, right: 410, bottom: 320, x: 10, y: 20, toJSON: () => ({}) };

function setup(source: DesktopDropSource | null = "tauri", reason?: string, areaBox: Partial<typeof box> = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = 200;
  canvas.height = 100;
  canvas.getBoundingClientRect = () => box;
  const area = document.createElement("div");
  area.appendChild(canvas);
  area.getBoundingClientRect = () => ({ ...box, left: 0, top: 0, x: 0, y: 0, ...areaBox });
  document.elementFromPoint = vi.fn((x: number, y: number) => {
    const r = area.getBoundingClientRect();
    return x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height ? canvas : document.body;
  });
  const desk = { offerFiles: vi.fn(async () => {}), sendContent: vi.fn(async () => {}) };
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
  cleanup();
  h.handler = null;
  h.pickLocalPaths.mockReset();
  h.pickLocalPath.mockReset();
  h.uploadPick.mockReset();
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

  it("converts physical pixels with the device pixel ratio on Windows", async () => {
    h.platform = "windows";
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    const { desk } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "drop", paths: ["/a/x.txt"], position: { x: 420, y: 340 } });
    expect(desk.offerFiles).toHaveBeenCalledWith(["/a/x.txt"], { x: 100, y: 50 });
  });

  it("keeps logical drop coordinates unscaled on Linux and macOS HiDPI", async () => {
    h.platform = "linux";
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    const { desk } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    await emit({ type: "drop", paths: ["/a/x.txt"], position: { x: 210, y: 170 } });
    expect(desk.offerFiles).toHaveBeenCalledWith(["/a/x.txt"], { x: 100, y: 50 });
  });

  it("ignores hover and drop when a dialog covers the desktop area", async () => {
    const { desk, view } = setup();
    await waitFor(() => expect(h.handler).not.toBeNull());
    const dialog = document.createElement("div");
    document.body.appendChild(dialog);
    document.elementFromPoint = vi.fn(() => dialog);
    await emit({ type: "enter", paths: ["/a/export.json"], position: { x: 210, y: 170 } });
    expect(view.result.current).toBeNull();
    await emit({ type: "drop", paths: ["/a/export.json"], position: { x: 210, y: 170 } });
    expect(desk.offerFiles).not.toHaveBeenCalled();
    dialog.remove();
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

  it("reads the device pixel ratio for each event on Windows", async () => {
    h.platform = "windows";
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

function html5(type: string, x: number, y: number, items?: FakeItem[], files?: File[]) {
  const e = fakeFileDrag(type, { x, y, items, files });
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
  const pdfContent = { uri: "webview-file:a.pdf", name: "a.pdf", size: 5 };

  it("sends files dropped from the Files app to be pasted at the drop point", async () => {
    const { desk, view } = setup("webview");
    const over = html5("dragover", 210, 170);
    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer!.dropEffect).toBe("copy");
    expect(view.result.current).toEqual({ count: null, marker: { left: 210, top: 170 } });
    const drop = html5("drop", 210, 170, [fileItem(pdf)], [pdf]);
    expect(drop.defaultPrevented).toBe(true);
    expect(view.result.current).toBeNull();
    await waitFor(() => expect(desk.sendContent).toHaveBeenCalledExactlyOnceWith([pdfContent], { x: 100, y: 50 }));
    expect(desk.offerFiles).not.toHaveBeenCalled();
    expect(h.handler).toBeNull();
  });

  it("sends a dropped folder with the files inside it", async () => {
    const { desk } = setup("webview");
    html5("drop", 210, 170, [folderItem(folderEntry("v1.2", [pdf]))]);
    await waitFor(() => expect(desk.sendContent).toHaveBeenCalledExactlyOnceWith(
      [{ uri: "webview-file:v1.2", name: "v1.2", size: 5, isDir: true }], { x: 100, y: 50 }));
    expect(h.appToast).not.toHaveBeenCalled();
  });

  it("does nothing with a drop outside the visible desktop area", async () => {
    const { desk, view } = setup("webview", undefined, { width: 100, height: 100, right: 100, bottom: 100 });
    expect(html5("dragover", 210, 170).dataTransfer!.dropEffect).toBe("none");
    expect(view.result.current).toBeNull();
    html5("drop", 210, 170, [fileItem(pdf)], [pdf]);
    html5("drop", 900, 900, [fileItem(pdf)], [pdf]);
    await act(async () => {});
    expect(desk.sendContent).not.toHaveBeenCalled();
  });

  it("shows the overlay but sends nothing when file copy is unavailable", async () => {
    const { desk, view } = setup("webview", "VNC has no file transfer");
    expect(html5("dragover", 210, 170).dataTransfer!.dropEffect).toBe("none");
    expect(view.result.current).toEqual({ count: null, marker: { left: 210, top: 170 } });
    html5("drop", 210, 170, [fileItem(pdf)], [pdf]);
    await act(async () => {});
    expect(desk.sendContent).not.toHaveBeenCalled();
  });

  it("leaves a folder it cannot read out and says why", async () => {
    const { desk } = setup("webview");
    html5("drop", 210, 170, [folderItem(), fileItem(pdf)]);
    await waitFor(() => expect(desk.sendContent).toHaveBeenCalledExactlyOnceWith([pdfContent], { x: 100, y: 50 }));
    expect(h.appToast).toHaveBeenCalledExactlyOnceWith("warning", "fileTransfer.common.foldersLeftOut");
  });

  it("sends nothing when only unreadable folders are dropped", async () => {
    const { desk } = setup("webview");
    html5("drop", 210, 170, [folderItem()]);
    await waitFor(() => expect(h.appToast).toHaveBeenCalledExactlyOnceWith("warning", "fileTransfer.common.foldersLeftOut"));
    expect(desk.sendContent).not.toHaveBeenCalled();
  });

  it("clears the overlay when the drag leaves the window", () => {
    const { view } = setup("webview");
    html5("dragover", 210, 170);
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
    const over = html5("dragover", 210, 170);
    const drop = html5("drop", 210, 170, [fileItem(pdf)], [pdf]);
    await act(async () => {});
    expect(over.defaultPrevented).toBe(false);
    expect(drop.defaultPrevented).toBe(false);
    expect(view.result.current).toBeNull();
    expect(desk.sendContent).not.toHaveBeenCalled();
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });
});

describe("sendLocalFiles", () => {
  it("offers the picked files without a paste point", async () => {
    h.pickLocalPaths.mockResolvedValue(["/a", "/b"]);
    const desk = { offerFiles: vi.fn(async () => {}) };
    await sendLocalFiles(desk as unknown as DesktopSession);
    expect(desk.offerFiles).toHaveBeenCalledExactlyOnceWith(["/a", "/b"]);
  });

  it("on a phone sends the picked files, to be copied in their transfer row", async () => {
    h.platform = "android";
    const picked = [{ uri: "content://a/1", name: "a.pdf", size: 5 }];
    h.uploadPick.mockResolvedValue(picked);
    const desk = { id: "s1", offerFiles: vi.fn(async () => {}), sendContent: vi.fn(async () => {}) };
    await sendLocalFiles(desk as unknown as DesktopSession);
    expect(h.pickLocalPaths).not.toHaveBeenCalled();
    expect(desk.sendContent).toHaveBeenCalledExactlyOnceWith(picked);
    expect(desk.offerFiles).not.toHaveBeenCalled();
  });

  it("on a phone a picker failure is shown and nothing is sent", async () => {
    h.platform = "ios";
    h.uploadPick.mockRejectedValue(new Error("No space left on device"));
    const desk = { id: "s1", sendContent: vi.fn(async () => {}) };
    await sendLocalFiles(desk as unknown as DesktopSession);
    expect(desk.sendContent).not.toHaveBeenCalled();
    expect(h.appToast).toHaveBeenCalledExactlyOnceWith("error", "Error: No space left on device");
  });

  it("sends a picked folder, and nothing when the folder picker is cancelled", async () => {
    h.pickLocalPath.mockResolvedValueOnce("/home/a/d").mockResolvedValueOnce(null);
    const desk = { offerFiles: vi.fn(async (_paths: string[]) => {}) };
    await sendLocalFiles(desk as unknown as DesktopSession, true);
    await sendLocalFiles(desk as unknown as DesktopSession, true);
    expect(h.pickLocalPath).toHaveBeenCalledWith({ directory: true });
    expect(desk.offerFiles.mock.calls.map(([paths]) => paths)).toEqual([["/home/a/d"], []]);
  });
});
