// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import i18next from "i18next";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  pickLocalPath: vi.fn(),
  dragOut: vi.fn(async () => {}),
  shareStaged: vi.fn((_paths: string[], _names: string[], _wanted: { name: string }[]) => {}),
  downloadTempPath: vi.fn(async (id: string, name: string) => `/cache/voltius-downloads/${id}/${name}`),
  appToast: vi.fn(),
  confirmBytes: 50 * 1024 * 1024,
  platform: "windows" as string | null,
  t: ((key: string) => key) as (key: string, options?: Record<string, unknown>) => string,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => h.t(key, options) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/sftp", () => ({ pickLocalPath: h.pickLocalPath }));
vi.mock("@/utils/platform", () => ({ usePlatform: () => h.platform, isMobilePlatform: (p: string | null) => p === "android" || p === "ios" }));
vi.mock("@/services/downloads", () => ({ downloadTempPath: h.downloadTempPath }));
vi.mock("@/services/share", () => ({ SHARE_CONFIRM_BYTES: h.confirmBytes, shareStageId: (id: string) => `share-${id}`, shareStaged: h.shareStaged }));
vi.mock("@/services/appToast", () => ({ appToast: h.appToast }));
vi.mock("@/services/backendErrors", () => ({ describeError: (e: unknown) => String(e) }));
vi.mock("@/components/mobile/sheets/BottomSheet", () => ({
  default: ({ title, children, footer }: { title?: string; children: ReactNode; footer?: ReactNode }) => <div role="dialog" aria-label={title}>{children}{footer}</div>,
}));

import en from "@/i18n/locales/en/desktop.json";
import { FilesTray } from "./FilesTray";
import { AUTO_FETCH_MAX_BYTES, FILES_ANCHOR, remoteList, type RemoteFile, type WrittenPath } from "@/lib/desktop/remoteFiles";

const f = (index: number, path: string, size: number | null = 100): RemoteFile => ({ index, path, size, isDir: false });

const tray = (files: RemoteFile[], items = {}, onSend = vi.fn(), fetched: WrittenPath[] = []) => {
  const fetchFiles = vi.fn(async (_indices: number[], _dest?: string) => fetched);
  const zipFolder = vi.fn(async (_listId: number, _index: number) => "/stage/d.zip");
  const autoFetchOnce = vi.fn();
  const onClose = vi.fn();
  const cancelTransfer = vi.fn((_transferId: string) => {});
  render(<FilesTray list={remoteList(4, files)} items={items} autoFetchOnce={autoFetchOnce} fetchFiles={fetchFiles} zipFolder={zipFolder} cancelTransfer={cancelTransfer} dragOut={h.dragOut} onSend={onSend} onClose={onClose} />);
  return Object.assign(fetchFiles, { zipFolder, autoFetchOnce, onClose, cancelTransfer });
};

const phoneTray = (files: RemoteFile[], fetched: WrittenPath[] = [], onSend = vi.fn()) => {
  h.platform = "android";
  return tray(files, {}, onSend, fetched);
};

beforeAll(async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
  h.t = (key, options) => String(options ? i18n.t(key, options as { count: number }) : i18n.t(key));
});

afterEach(() => {
  cleanup();
  h.pickLocalPath.mockReset();
  h.dragOut.mockClear();
  h.shareStaged.mockClear();
  h.downloadTempPath.mockClear();
  h.appToast.mockClear();
  h.platform = "windows";
});

describe("FilesTray", () => {
  test("opening the tray asks the session to auto-fetch, which it does once per list", () => {
    const fetchFiles = tray([f(0, "a.txt"), f(1, "d/x")]);
    expect(fetchFiles.autoFetchOnce).toHaveBeenCalledOnce();
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  test("Escape and a click outside close the tray; a click inside or on its anchor does not", () => {
    const { onClose } = tray([f(0, "a.txt")]);
    const anchor = document.createElement("button");
    anchor.setAttribute(FILES_ANCHOR, "");
    document.body.append(anchor);
    fireEvent.mouseDown(screen.getByText("a.txt"));
    fireEvent.mouseDown(anchor);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledOnce();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    anchor.remove();
  });

  test("a big list fetches nothing, offers Fetch and warns", () => {
    const fetchFiles = tray([f(0, "huge.bin", AUTO_FETCH_MAX_BYTES + 1), f(1, "b.txt")]);
    expect(fetchFiles).not.toHaveBeenCalled();
    expect(screen.getAllByText("Fetch")).toHaveLength(2);
    expect(screen.getByText(/Large copies/)).toBeTruthy();
    fireEvent.click(screen.getAllByText("Fetch")[1]);
    expect(fetchFiles).toHaveBeenCalledWith([1], undefined);
  });

  test("Save all asks for a folder and fetches every item into it", async () => {
    h.pickLocalPath.mockResolvedValue("/dest");
    const fetchFiles = tray([f(0, "a", 1), f(1, "b", 1)], { 0: { status: "ready", paths: [] }, 1: { status: "ready", paths: [] } });
    fireEvent.click(screen.getByText("Save all…"));
    await waitFor(() => expect(fetchFiles).toHaveBeenCalledWith([0, 1], "/dest"));
    expect(h.pickLocalPath).toHaveBeenCalledWith({ directory: true });
  });

  test("cancelling the folder picker fetches nothing", async () => {
    h.pickLocalPath.mockResolvedValue(null);
    const fetchFiles = tray([f(0, "a", 1)], { 0: { status: "ready", paths: [] } });
    fireEvent.click(screen.getByTitle("Save to…"));
    await waitFor(() => expect(h.pickLocalPath).toHaveBeenCalled());
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  test("shows an item's error line", () => {
    tray([f(0, "a", AUTO_FETCH_MAX_BYTES + 1)], { 0: { status: "error", error: "Not enough space" } });
    expect(screen.getByText("Not enough space")).toBeTruthy();
  });

  test("the header counts one item in the singular and hides the count when empty", () => {
    tray([f(0, "a.txt", 1)], { 0: { status: "ready", paths: [] } });
    expect(screen.getByText("1 item")).toBeTruthy();
    cleanup();
    tray([]);
    expect(screen.queryByText(/\d+ items?/)).toBeNull();
    expect(screen.getByText(/Nothing copied yet/)).toBeTruthy();
  });

  test("a folder row counts its files in the singular too", () => {
    tray([f(0, "d/a", 1)], { 0: { status: "ready", paths: [] } });
    expect(screen.getByText("1 file · 1 B")).toBeTruthy();
  });

  test("an unknown size leaves no dangling separator on the folder row or the note", () => {
    tray([f(0, "d/a", null), f(1, "d/b", 5)]);
    expect(screen.getByText("2 files")).toBeTruthy();
    expect(screen.getByText("Large copies aren't downloaded automatically: fetch what you need, or drag a row to fetch it.")).toBeTruthy();
    expect(screen.queryByText(/·\s*$/)).toBeNull();
  });

  const pointer = (target: Element, type: string, x: number, buttons = 1) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, buttons, clientX: x, clientY: 5 }));
  const dragRow = (text: string, dx = 6, from: Element = screen.getByText(text).closest(".group") as HTMLElement) => {
    pointer(from, "pointerdown", 10);
    pointer(from, "pointermove", 10 + dx);
  };

  test("dragging a ready row hands its exact paths to the native drag", () => {
    tray([f(0, "a.txt")], { 0: { status: "ready", paths: ["/c/a (2).txt"] } });
    dragRow("a.txt");
    expect(h.dragOut).toHaveBeenCalledWith(0, ["/c/a (2).txt"]);
    expect(screen.getByText("Ready to drag")).toBeTruthy();
  });

  test("a move under 4 px does not start a drag", () => {
    tray([f(0, "a.txt")], { 0: { status: "ready", paths: ["/c/a.txt"] } });
    dragRow("a.txt", 3);
    expect(h.dragOut).not.toHaveBeenCalled();
  });

  test("dragging an idle row starts its fetch and does not drag", () => {
    const fetchFiles = tray([f(0, "huge.bin", AUTO_FETCH_MAX_BYTES + 1), f(1, "d/x"), f(2, "d/y")]);
    dragRow("d");
    expect(fetchFiles).toHaveBeenCalledWith([1, 2], undefined);
    expect(h.dragOut).not.toHaveBeenCalled();
  });

  test("the phone layout has no grip and never drags", () => {
    h.platform = "android";
    tray([f(0, "a.txt")], { 0: { status: "ready", paths: ["/c/a.txt"] } });
    expect(document.querySelector(".cursor-grab")).toBeNull();
    dragRow("a.txt");
    expect(h.dragOut).not.toHaveBeenCalled();
  });

  test("moving over a row with no button held after a press elsewhere never drags or fetches", () => {
    const fetchFiles = tray([f(0, "huge.bin", AUTO_FETCH_MAX_BYTES + 1), f(1, "b.txt")], { 1: { status: "ready", paths: ["/c/b.txt"] } });
    const row = screen.getByText("b.txt").closest(".group") as HTMLElement;
    const idle = screen.getByText("huge.bin").closest(".group") as HTMLElement;
    pointer(row, "pointerdown", 10);
    pointer(row, "pointermove", 11, 0);
    pointer(row, "pointermove", 40, 0);
    pointer(idle, "pointerdown", 10);
    pointer(idle, "pointermove", 11, 0);
    pointer(idle, "pointermove", 40, 0);
    expect(h.dragOut).not.toHaveBeenCalled();
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  test("a press that starts on the Fetch or Save button and moves far neither drags nor fetches", () => {
    const fetchFiles = tray([f(0, "huge.bin", AUTO_FETCH_MAX_BYTES + 1)]);
    dragRow("huge.bin", 30, screen.getByText("Fetch"));
    dragRow("huge.bin", 30, screen.getByLabelText("Save to…"));
    expect(h.dragOut).not.toHaveBeenCalled();
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  test("dragging an error row starts a fetch with every index of the row", () => {
    const fetchFiles = tray([f(3, "d/a"), f(4, "d/b")], { 3: { status: "error", error: "gone" } });
    fetchFiles.mockClear();
    dragRow("d");
    expect(fetchFiles).toHaveBeenCalledWith([3, 4], undefined);
    expect(h.dragOut).not.toHaveBeenCalled();
  });

  test("dragging a fetching row does nothing", () => {
    const fetchFiles = tray([f(0, "a.txt")], { 0: { status: "fetching" } });
    dragRow("a.txt");
    expect(fetchFiles).not.toHaveBeenCalled();
    expect(h.dragOut).not.toHaveBeenCalled();
  });

  test("a fetching row offers Cancel in place of Save, for its own transfer", () => {
    const fetchFiles = tray([f(0, "a.txt")], { 0: { status: "fetching", transferId: "t9", transferred: 1, total: 4 } });
    expect(screen.getByText("25%")).toBeTruthy();
    expect(screen.queryByLabelText("Save to…")).toBeNull();
    fireEvent.click(screen.getByLabelText("common.action.cancel"));
    expect(fetchFiles.cancelTransfer).toHaveBeenCalledExactlyOnceWith("t9");
  });

  test("Send files… calls onSend even with nothing copied", () => {
    const onSend = vi.fn();
    tray([], {}, onSend);
    fireEvent.click(screen.getByText("Send files…"));
    expect(onSend).toHaveBeenCalledExactlyOnceWith(false);
  });

  test("on desktop Send a folder… sends a folder", () => {
    const onSend = vi.fn();
    tray([], {}, onSend);
    const folder = screen.getByTitle("Send a folder…");
    expect(folder.hasAttribute("data-greyed-reason")).toBe(false);
    fireEvent.click(folder);
    expect(onSend).toHaveBeenCalledExactlyOnceWith(true);
  });
});

describe("FilesTray on phones", () => {
  test("never fetches on open, even a small copy, and has no Fetch button", () => {
    const fetchFiles = phoneTray([f(0, "a.txt"), f(1, "d/x")]);
    expect(fetchFiles).not.toHaveBeenCalled();
    expect(fetchFiles.autoFetchOnce).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Copied on remote" })).toBeTruthy();
    expect(screen.queryByText("Fetch")).toBeNull();
  });

  test("sharing a folder fetches it into a share folder, zips it, then shares the zip", async () => {
    const fetchFiles = phoneTray([f(3, "d/a"), f(4, "d/b")], [{ index: 3, path: "/stage/d/a" }, { index: 4, path: "/stage/d/b" }]);
    expect(screen.getByText("2 files · 200 B · saved as a .zip")).toBeTruthy();
    fireEvent.click(screen.getByTitle("Save or share"));
    await waitFor(() => expect(h.shareStaged).toHaveBeenCalledWith(["/stage/d.zip"], ["d.zip"], [expect.objectContaining({ name: "d" })]));
    expect(h.downloadTempPath).toHaveBeenCalledWith(expect.stringMatching(/^share-/), "share");
    expect(fetchFiles).toHaveBeenCalledWith([3, 4], expect.stringMatching(/^\/cache\/voltius-downloads\/share-[^/]+$/));
    expect(fetchFiles.zipFolder).toHaveBeenCalledExactlyOnceWith(4, 3);
    expect(fetchFiles.mock.invocationCallOrder[0]).toBeLessThan(fetchFiles.zipFolder.mock.invocationCallOrder[0]);
  });

  test("Save all shares every row, files as fetched and folders zipped", async () => {
    const fetchFiles = phoneTray([f(0, "a.txt"), f(1, "d/x")], [{ index: 0, path: "/stage/a.txt" }, { index: 1, path: "/stage/d/x" }]);
    fireEvent.click(screen.getByText("Save all"));
    await waitFor(() => expect(h.shareStaged).toHaveBeenCalledWith(["/stage/a.txt", "/stage/d.zip"], ["a.txt", "d.zip"], [expect.objectContaining({ name: "a.txt" }), expect.objectContaining({ name: "d" })]));
    expect(fetchFiles).toHaveBeenCalledWith([0, 1], expect.any(String));
    expect(fetchFiles.zipFolder).toHaveBeenCalledExactlyOnceWith(4, 1);
  });

  test("a share above the confirm size asks before fetching", async () => {
    const fetchFiles = phoneTray([f(0, "big.iso", h.confirmBytes + 1)], [{ index: 0, path: "/stage/big.iso" }]);
    fireEvent.click(screen.getByTitle("Save or share"));
    expect(fetchFiles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("mobile.share.action"));
    await waitFor(() => expect(h.shareStaged).toHaveBeenCalledWith(["/stage/big.iso"], ["big.iso"], [expect.objectContaining({ name: "big.iso" })]));
    expect(fetchFiles.zipFolder).not.toHaveBeenCalled();
  });

  const settle = () => new Promise((done) => setTimeout(done, 0));

  test("a failed fetch shares nothing and leaves the error to the row", async () => {
    const fetchFiles = phoneTray([f(0, "a.txt")]);
    fetchFiles.mockRejectedValueOnce(new Error("Not enough space"));
    fireEvent.click(screen.getByTitle("Save or share"));
    await waitFor(() => expect(fetchFiles).toHaveBeenCalled());
    await settle();
    await settle();
    expect(h.shareStaged).not.toHaveBeenCalled();
    expect(h.appToast).not.toHaveBeenCalled();
  });

  test("a share staging folder that can't be made is reported and fetches nothing", async () => {
    const fetchFiles = phoneTray([f(0, "a.txt")]);
    h.downloadTempPath.mockRejectedValueOnce(new Error("disk full"));
    fireEvent.click(screen.getByTitle("Save or share"));
    await waitFor(() => expect(h.appToast).toHaveBeenCalledWith("error", "Error: disk full"));
    expect(fetchFiles).not.toHaveBeenCalled();
    expect(h.shareStaged).not.toHaveBeenCalled();
  });

  test("a file the fetch didn't write leaves the share short of what was asked", async () => {
    phoneTray([f(0, "a.txt"), f(1, "b.txt")], [{ index: 0, path: "/stage/a.txt" }]);
    fireEvent.click(screen.getByText("Save all"));
    const wanted = [expect.objectContaining({ name: "a.txt" }), expect.objectContaining({ name: "b.txt" })];
    await waitFor(() => expect(h.shareStaged).toHaveBeenCalledWith(["/stage/a.txt"], ["a.txt"], wanted));
  });

  test("a folder being zipped shows the zip progress and can be cancelled", () => {
    h.platform = "android";
    const tray4 = tray([f(3, "d/a"), f(4, "d/b")], { 3: { status: "zipping", transferId: "z1", transferred: 50, total: 200 } });
    expect(screen.getByText("Zipping 25%")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("common.action.cancel"));
    expect(tray4.cancelTransfer).toHaveBeenCalledExactlyOnceWith("z1");
  });

  test("a zip that fails or is cancelled shares nothing and leaves the reason to its row", async () => {
    const fetchFiles = phoneTray([f(3, "d/a"), f(4, "d/b")], [{ index: 3, path: "/stage/d/a" }, { index: 4, path: "/stage/d/b" }]);
    fetchFiles.zipFolder.mockRejectedValueOnce(new Error("Transfer cancelled"));
    fireEvent.click(screen.getByTitle("Save or share"));
    await waitFor(() => expect(fetchFiles.zipFolder).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 0));
    expect(h.shareStaged).not.toHaveBeenCalled();
    expect(h.appToast).not.toHaveBeenCalled();
  });

  test("the large-copy note drops the drag clause, sized or not", () => {
    phoneTray([f(0, "huge.bin", AUTO_FETCH_MAX_BYTES + 1)]);
    expect(screen.getByText(/^\S+ MB copied\. Large copies aren't downloaded automatically\.$/)).toBeTruthy();
    cleanup();
    phoneTray([f(0, "d/a", null)]);
    expect(screen.getByText("Large copies aren't downloaded automatically.")).toBeTruthy();
    expect(screen.queryByText(/drag/)).toBeNull();
  });

  test("sends files only: the folder button is greyed with the reason", () => {
    const onSend = vi.fn();
    phoneTray([], [], onSend);
    const folder = screen.getByTitle("Phones can only send files");
    expect(folder).toHaveProperty("disabled", true);
    expect(folder.hasAttribute("data-greyed-reason")).toBe(true);
    fireEvent.click(screen.getByText("Send files…"));
    expect(onSend).toHaveBeenCalledExactlyOnceWith(false);
  });
});
