import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Connection } from "@/types";

const h = vi.hoisted(() => ({ connections: [] as { id: string; name: string }[], teamIds: new Set<string>(), wslDistros: [] as string[], os: "linux" }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/sync", () => ({ scheduleSync: vi.fn() }));
vi.mock("@/hooks/useAllConnections", () => ({ useAllConnections: () => h.connections }));
vi.mock("@/services/myDevices", () => ({ useMyDevices: () => [], routeLabel: () => "" }));
vi.mock("@/hooks/useWslDistros", () => ({ useWslDistros: () => h.wslDistros }));
vi.mock("@/services/teamConnectionIds", () => ({ isTeamConnection: (id: string) => h.teamIds.has(id) }));
vi.mock("@/utils/platform", async (importOriginal) => ({ ...(await importOriginal<object>()), usePlatform: () => h.os }));

import { SavedPairsBar } from "./SavedPairsBar";
import { savedPairs, type PairBody, type PairEnds } from "@/services/sftpPairs";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";

const dev: PairBody = {
  name: "dev to deploy",
  left: { kind: "remote", connectionId: "c-dev", path: "/srv/app" },
  right: { kind: "remote", connectionId: "c-deploy", path: "/opt/app" },
};
const home: PairBody = { name: "Backups", left: { kind: "local", path: "/home/u" }, right: { kind: "remote", connectionId: "c-dev", path: "/var/backups" } };
const elsewhere: PairEnds = { left: { kind: "local", path: "/tmp" }, right: { kind: "remote", connectionId: "c-dev", path: "/etc" } };

const onOpen = vi.fn();
const onRenaming = vi.fn();
const bar = (props: { shown?: PairEnds | null; renaming?: string | null } = {}) =>
  render(<SavedPairsBar shown={props.shown ?? null} renaming={props.renaming ?? null} onRenaming={onRenaming} onOpen={onOpen} />);
const pairs = () => savedPairs(useSftpPairsStore.getState().rows);
const menuOn = (name: string) => fireEvent.contextMenu(screen.getByRole("button", { name }));

beforeEach(() => {
  h.connections = [{ id: "c-dev", name: "dev" }, { id: "c-deploy", name: "deploy" }];
  h.teamIds = new Set();
  h.wslDistros = [];
  h.os = "linux";
  onOpen.mockClear();
  onRenaming.mockClear();
  useSftpPairsStore.setState({ rows: {} });
  useRecentPairsStore.setState({ rows: [] });
});
afterEach(cleanup);

test("nothing is shown until a pair is saved", () => {
  const { container } = bar();
  expect(container.firstChild).toBeNull();
});

test("a click opens the pair with both of its hosts", () => {
  const id = useSftpPairsStore.getState().save(dev);
  useSftpPairsStore.getState().save(home);
  bar();

  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Backups", "dev to deploy"]);
  fireEvent.click(screen.getByRole("button", { name: "dev to deploy" }));

  expect(onOpen).toHaveBeenCalledWith({ id, ...dev }, {
    left: { kind: "remote", connection: h.connections[0] as Connection },
    right: { kind: "remote", connection: h.connections[1] as Connection },
  });
  expect(screen.getByRole("button", { name: "dev to deploy" }).title).toBe("dev: /srv/app\ndeploy: /opt/app");
});

test("a pair whose host this device lacks cannot be opened, and says why", () => {
  h.connections = [{ id: "c-dev", name: "dev" }];
  useSftpPairsStore.getState().save(dev);
  bar();

  const chip = screen.getByRole("button", { name: "dev to deploy" });
  fireEvent.click(chip);

  expect(onOpen).not.toHaveBeenCalled();
  expect(chip.getAttribute("aria-disabled")).toBe("true");
  expect(chip.title).toBe("fileTransfer.pairs.hostUnavailable");
});

test("a pair on a WSL distro this machine lacks cannot be opened", () => {
  useSftpPairsStore.getState().save({ ...home, left: { kind: "local", wslDistro: "Ubuntu", path: "/home/u" } });
  bar();

  fireEvent.click(screen.getByRole("button", { name: "Backups" }));

  expect(onOpen).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Backups" }).getAttribute("aria-disabled")).toBe("true");
});

test("a pair whose local folder was saved on the other side of Windows and POSIX cannot be opened, and says why", () => {
  useSftpPairsStore.getState().save(home);
  useSftpPairsStore.getState().save({ ...home, name: "Windows backups", left: { kind: "local", path: "C:\\Users\\u" } });
  bar();

  const windows = screen.getByRole("button", { name: "Windows backups" });
  fireEvent.click(windows);
  expect(onOpen).not.toHaveBeenCalled();
  expect(windows.getAttribute("aria-disabled")).toBe("true");
  expect(windows.title).toBe("fileTransfer.pairs.otherOs");
  expect(screen.getByRole("button", { name: "Backups" }).getAttribute("aria-disabled")).toBe("false");

  cleanup();
  h.os = "windows";
  bar();
  expect(screen.getByRole("button", { name: "Backups" }).title).toBe("fileTransfer.pairs.otherOs");
  expect(screen.getByRole("button", { name: "Windows backups" }).getAttribute("aria-disabled")).toBe("false");
});

test("the ContextMenu key and Shift+F10 open a focused pair's menu, which takes focus and hands it back on Escape", () => {
  useSftpPairsStore.getState().save(dev);
  bar();
  const chip = screen.getByRole("button", { name: "dev to deploy" });
  const item = (label: string) => screen.getByText(label).closest("button");

  for (const key of [{ key: "ContextMenu" }, { key: "F10", shiftKey: true }]) {
    chip.focus();
    fireEvent.keyDown(chip, key);
    expect(document.activeElement).toBe(item("common.action.rename"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(item("common.action.delete"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("common.action.rename"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByText("common.action.rename")).toBeNull();
    expect(document.activeElement).toBe(chip);
  }

  fireEvent.keyDown(chip, { key: "F10" });
  expect(screen.queryByText("common.action.rename")).toBeNull();
});

test("the pair the panes are showing is marked", () => {
  useSftpPairsStore.getState().save(dev);
  useSftpPairsStore.getState().save(home);
  bar({ shown: { left: dev.left, right: dev.right } });

  expect(screen.getByRole("button", { name: "dev to deploy" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Backups" }).getAttribute("aria-pressed")).toBe("false");
});

test("a pair can be pointed at the folders its hosts show now", () => {
  const id = useSftpPairsStore.getState().save(dev);
  const moved: PairEnds = { left: { ...dev.left, path: "/srv/next" }, right: { ...dev.right, path: "/opt/next" } };
  bar({ shown: moved });

  menuOn("dev to deploy");
  fireEvent.click(screen.getByText("fileTransfer.pairs.update"));

  expect(pairs()).toEqual([{ id, name: "dev to deploy", ...moved }]);
});

test("panes on other hosts can only replace the pair, not update its folders", () => {
  const id = useSftpPairsStore.getState().save(dev);
  bar({ shown: elsewhere });

  menuOn("dev to deploy");
  expect(screen.getByText("fileTransfer.pairs.update").closest("button")).toMatchObject({ disabled: true, title: "fileTransfer.pairs.updateNeedsSameHosts" });
  fireEvent.click(screen.getByText("fileTransfer.pairs.replace"));

  expect(pairs()).toEqual([{ id, name: "dev to deploy", ...elsewhere }]);
});

test("updating is refused until both sides are connected, and for a team host", () => {
  h.teamIds = new Set(["c-dev"]);
  useSftpPairsStore.getState().save(dev);
  const view = bar();

  menuOn("dev to deploy");
  expect(screen.getByText("fileTransfer.pairs.update").closest("button")).toMatchObject({ disabled: true, title: "fileTransfer.pairs.needsBothSides" });

  view.unmount();
  bar({ shown: elsewhere });
  menuOn("dev to deploy");
  expect(screen.getByText("fileTransfer.pairs.update").closest("button")).toMatchObject({ disabled: true, title: "fileTransfer.pairs.noTeamHosts" });
  expect(screen.getByText("fileTransfer.pairs.replace").closest("button")).toMatchObject({ disabled: true, title: "fileTransfer.pairs.noTeamHosts" });
});

test("a pair can be deleted from its menu", () => {
  useSftpPairsStore.getState().save(dev);
  const { container } = bar();

  menuOn("dev to deploy");
  fireEvent.click(screen.getByText("common.action.delete"));

  expect(pairs()).toEqual([]);
  expect(container.firstChild).toBeNull();
});

test("the menu asks for a rename, and the typed name is kept", () => {
  const id = useSftpPairsStore.getState().save(dev);
  const view = bar();
  menuOn("dev to deploy");
  fireEvent.click(screen.getByText("common.action.rename"));
  expect(onRenaming).toHaveBeenCalledWith(id);

  view.unmount();
  bar({ renaming: id });
  const field = screen.getByLabelText("fileTransfer.pairs.nameLabel");
  fireEvent.change(field, { target: { value: "  Alt-AI  " } });
  fireEvent.keyDown(field, { key: "Enter" });

  expect(pairs()[0].name).toBe("Alt-AI");
  expect(onRenaming).toHaveBeenLastCalledWith(null);
});

test("an emptied name keeps the one the pair had", () => {
  const id = useSftpPairsStore.getState().save(dev);
  bar({ renaming: id });
  const field = screen.getByLabelText("fileTransfer.pairs.nameLabel");
  fireEvent.change(field, { target: { value: "   " } });
  fireEvent.keyDown(field, { key: "Enter" });

  expect(pairs()[0].name).toBe("dev to deploy");
  expect(onRenaming).toHaveBeenLastCalledWith(null);
});

const RECENT = "dev ↔ deploy";
const recent: PairEnds = { left: dev.left, right: dev.right };

test("a recent pair is named after its hosts and opens on its last folders", () => {
  useRecentPairsStore.getState().note(recent);
  bar();

  fireEvent.click(screen.getByRole("button", { name: RECENT }));

  expect(screen.getByTitle("fileTransfer.pairs.recentLabel")).toBeTruthy();
  expect(screen.queryByTitle("fileTransfer.pairs.label")).toBeNull();
  expect(onOpen.mock.calls[0][0]).toMatchObject(recent);
});

test("saving a recent pair keeps it under its name, ready to be renamed, and drops the recent one", () => {
  useRecentPairsStore.getState().note(recent);
  bar();
  menuOn(RECENT);
  fireEvent.click(screen.getByText("fileTransfer.pairs.saveRecent"));

  expect(pairs()).toEqual([{ id: expect.any(String), name: RECENT, ...recent }]);
  expect(onRenaming).toHaveBeenCalledWith(pairs()[0].id);
  expect(screen.queryByTitle("fileTransfer.pairs.recentLabel")).toBeNull();
});

test("a recent pair can be removed", () => {
  useRecentPairsStore.getState().note(recent);
  const { container } = bar();
  menuOn(RECENT);
  fireEvent.click(screen.getByText("fileTransfer.pairs.removeRecent"));

  expect(container.firstChild).toBeNull();
});

test("a recent pair with a team host opens but cannot be saved, and says why", () => {
  h.teamIds = new Set(["c-dev"]);
  useRecentPairsStore.getState().note(recent);
  bar();
  menuOn(RECENT);

  expect(screen.getByText("fileTransfer.pairs.saveRecent").closest("button")).toMatchObject({ disabled: true, title: "fileTransfer.pairs.noTeamHosts" });
});
