// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import i18next from "i18next";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ pickLocalPath: vi.fn(), dragOut: vi.fn(async () => {}), platform: "windows" as string | null, t: ((key: string) => key) as (key: string, options?: Record<string, unknown>) => string }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => h.t(key, options) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/sftp", () => ({ pickLocalPath: h.pickLocalPath }));
vi.mock("@/utils/platform", () => ({ usePlatform: () => h.platform, isMobilePlatform: (p: string | null) => p === "android" || p === "ios" }));

import en from "@/i18n/locales/en/desktop.json";
import { FilesTray } from "./FilesTray";
import { AUTO_FETCH_MAX_BYTES, type RemoteFile } from "./remoteFiles";

const f = (index: number, path: string, size: number | null = 100): RemoteFile => ({ index, path, size, isDir: false });

const tray = (files: RemoteFile[], items = {}, onSend = vi.fn()) => {
  const fetchFiles = vi.fn(async () => []);
  render(<FilesTray listId={1} files={files} items={items} fetchFiles={fetchFiles} dragOut={h.dragOut} onSend={onSend} onClose={vi.fn()} />);
  return fetchFiles;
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
  h.platform = "windows";
});

describe("FilesTray", () => {
  test("a small list is fetched once with every top-level index", async () => {
    const fetchFiles = tray([f(0, "a.txt"), f(1, "d/x"), f(2, "d/y")]);
    await waitFor(() => expect(fetchFiles).toHaveBeenCalledTimes(1));
    expect(fetchFiles).toHaveBeenCalledWith([0, 1, 2], undefined);
  });

  test("a folder without an entry of its own is fetched through every file in it", async () => {
    const fetchFiles = tray([f(3, "d/a"), f(4, "d/b")]);
    await waitFor(() => expect(fetchFiles).toHaveBeenCalledTimes(1));
    expect(fetchFiles).toHaveBeenCalledWith([3, 4], undefined);
  });

  test("a big list fetches nothing, offers Fetch and warns", () => {
    const fetchFiles = tray([f(0, "huge.bin", AUTO_FETCH_MAX_BYTES + 1), f(1, "b.txt")]);
    expect(fetchFiles).not.toHaveBeenCalled();
    expect(screen.getAllByText("Fetch")).toHaveLength(2);
    expect(screen.getByText(/Large copies/)).toBeTruthy();
    fireEvent.click(screen.getAllByText("Fetch")[1]);
    expect(fetchFiles).toHaveBeenCalledWith([1], undefined);
  });

  test("items already fetching or ready are not fetched again", () => {
    const fetchFiles = tray([f(0, "a"), f(1, "b")], { 0: { status: "ready", paths: ["/c/a"] }, 1: { status: "fetching" } });
    expect(fetchFiles).not.toHaveBeenCalled();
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
    const { container } = render(<FilesTray listId={1} files={[f(0, "a.txt")]} items={{ 0: { status: "ready", paths: ["/c/a.txt"] } }} fetchFiles={vi.fn(async () => [])} dragOut={h.dragOut} onSend={vi.fn()} onClose={vi.fn()} />);
    expect(container.querySelector(".cursor-grab")).toBeNull();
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

  test("without onSend there is no Send files… button", () => {
    render(<FilesTray listId={1} files={[]} items={{}} fetchFiles={vi.fn(async () => [])} dragOut={h.dragOut} onClose={vi.fn()} />);
    expect(screen.queryByText("Send files…")).toBeNull();
    expect(screen.getByText("Save all…")).toBeTruthy();
  });

  test("Send files… calls onSend even with nothing copied", () => {
    const onSend = vi.fn();
    tray([], {}, onSend);
    fireEvent.click(screen.getByText("Send files…"));
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});
