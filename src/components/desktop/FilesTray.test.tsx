// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const h = vi.hoisted(() => ({ pickLocalPath: vi.fn() }));
vi.mock("@/services/sftp", () => ({ pickLocalPath: h.pickLocalPath }));

import { FilesTray } from "./FilesTray";
import { AUTO_FETCH_MAX_BYTES, type RemoteFile } from "./remoteFiles";

const f = (index: number, path: string, size: number | null = 100): RemoteFile => ({ index, path, size, isDir: false });

const tray = (files: RemoteFile[], items = {}) => {
  const fetchFiles = vi.fn(async () => []);
  render(<FilesTray listId={1} files={files} items={items} fetchFiles={fetchFiles} onClose={vi.fn()} />);
  return fetchFiles;
};

afterEach(() => {
  cleanup();
  h.pickLocalPath.mockReset();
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
    expect(screen.getAllByText("desktop.files.fetch")).toHaveLength(2);
    expect(screen.getByText(/desktop\.files\.largeNote/)).toBeTruthy();
    fireEvent.click(screen.getAllByText("desktop.files.fetch")[1]);
    expect(fetchFiles).toHaveBeenCalledWith([1], undefined);
  });

  test("items already fetching or ready are not fetched again", () => {
    const fetchFiles = tray([f(0, "a"), f(1, "b")], { 0: { status: "ready", paths: ["/c/a"] }, 1: { status: "fetching" } });
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  test("Save all asks for a folder and fetches every item into it", async () => {
    h.pickLocalPath.mockResolvedValue("/dest");
    const fetchFiles = tray([f(0, "a", 1), f(1, "b", 1)], { 0: { status: "ready", paths: [] }, 1: { status: "ready", paths: [] } });
    fireEvent.click(screen.getByText("desktop.files.saveAll"));
    await waitFor(() => expect(fetchFiles).toHaveBeenCalledWith([0, 1], "/dest"));
    expect(h.pickLocalPath).toHaveBeenCalledWith({ directory: true });
  });

  test("cancelling the folder picker fetches nothing", async () => {
    h.pickLocalPath.mockResolvedValue(null);
    const fetchFiles = tray([f(0, "a", 1)], { 0: { status: "ready", paths: [] } });
    fireEvent.click(screen.getByTitle("desktop.files.saveTo"));
    await waitFor(() => expect(h.pickLocalPath).toHaveBeenCalled());
    expect(fetchFiles).not.toHaveBeenCalled();
  });

  test("shows an item's error line", () => {
    tray([f(0, "a", AUTO_FETCH_MAX_BYTES + 1)], { 0: { status: "error", error: "Not enough space" } });
    expect(screen.getByText("Not enough space")).toBeTruthy();
  });
});
