import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { HostChoice, SidePhase } from "./SFTPTypes";
import type { PairEnds, SavedPair } from "@/services/sftpPairs";

type PaneProps = { phase: SidePhase; host: HostChoice | null; onPick: (h: HostChoice) => void; onNavigate: (p: string) => void };
type BarProps = { shown: PairEnds | null; renaming: string | null; onOpen: (pair: SavedPair, hosts: Record<"left" | "right", HostChoice>) => void };

const h = vi.hoisted(() => ({
  panes: {} as Record<string, PaneProps>,
  bar: null as BarProps | null,
  windows: {} as Record<string, { panes: Record<string, PaneProps>; bar?: BarProps }>,
  connectFileBackend: vi.fn(),
  sftpClose: vi.fn(),
  missing: new Set<string>(),
  gates: new Map<string, Promise<void>>(),
  teamIds: new Set<string>(),
  os: "macos",
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
  Webview: { getByLabel: async () => null },
}));
vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));
vi.mock("@/utils/platform", async (importOriginal) => ({ ...(await importOriginal<object>()), usePlatform: () => h.os }));
vi.mock("@/services/sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/sync")>()),
  scheduleSync: vi.fn(),
}));
vi.mock("@/services/sftp", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/sftp")>()),
  sftpClose: h.sftpClose,
  sftpCanonicalize: async () => "/home/u",
  sftpIsDir: async (_sftpId: string, path: string) => { await h.gates.get(path); return !h.missing.has(path); },
  fsIsDir: async (path: string) => !h.missing.has(path),
  fsHomeDir: async () => "/Users/me",
}));
vi.mock("@/services/sftpTarget", () => ({ connectFileBackend: h.connectFileBackend }));
vi.mock("@/services/knownHosts", () => ({ cancelKnownHostPrompt: async () => {} }));
vi.mock("@/services/teamConnectionIds", () => ({ isTeamConnection: (id: string) => h.teamIds.has(id) }));
vi.mock("./SidePane", () => ({
  SidePane: (p: PaneProps & { side: string }) => {
    h.panes[p.side] = p;
    inWindow().panes[p.side] = p;
    return null;
  },
}));
vi.mock("./SavedPairsBar", () => ({
  SavedPairsBar: (p: BarProps) => {
    h.bar = p;
    inWindow().bar = p;
    return null;
  },
}));
vi.mock("./editor/EditorTabStrip", () => ({ EditorTabStrip: () => null }));
vi.mock("./editor/EditorDropOverlay", () => ({ EditorDropOverlay: () => null }));
vi.mock("./InternalDragGhost", () => ({ InternalDragGhost: () => null }));
vi.mock("./editor/TabDragGhost", () => ({ TabDragGhost: () => null }));

import SFTPPage from "./SFTPPage";
import { WorkspaceWindowContext, createWindowScope, disposeWindowScope, useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { savedPairs } from "@/services/sftpPairs";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { useUIStore } from "@/stores/uiStore";

const remote = (id: string) => ({
  kind: "remote",
  connection: { id, name: id, host: `${id}.example`, port: 22, username: "u", connection_type: "ssh" },
}) as unknown as HostChoice;
const local: HostChoice = { kind: "local" };

const devToDeploy: SavedPair = {
  id: "p1",
  name: "dev to deploy",
  left: { kind: "remote", connectionId: "dev", path: "/srv/app" },
  right: { kind: "remote", connectionId: "deploy", path: "/opt/app" },
};
function inWindow() {
  const id = useWorkspaceWindow()?.id ?? "main";
  return (h.windows[id] ??= { panes: {} });
}
const open = (pair: SavedPair, hosts: Record<"left" | "right", HostChoice>) => act(async () => { h.bar!.onOpen(pair, hosts); });
const phase = (side: "left" | "right") => h.panes[side].phase;
const saveButton = () => screen.getByTitle(/^fileTransfer\.pairs\./) as HTMLButtonElement;

beforeEach(() => {
  h.panes = {};
  h.bar = null;
  h.windows = {};
  h.missing = new Set();
  h.gates = new Map();
  h.teamIds = new Set();
  h.os = "macos";
  h.connectFileBackend.mockReset();
  h.sftpClose.mockReset().mockResolvedValue(undefined);
  useSftpPairsStore.setState({ rows: {} });
  useRecentPairsStore.setState({ rows: [] });
  useUIStore.setState({ sftpPanelOpen: true, pendingSftpPair: null });
});
afterEach(cleanup);

test("opening a pair connects both sides and lands each in its saved folder", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1").mockResolvedValueOnce("s2");
  render(<SFTPPage />);

  await open(devToDeploy, { left: remote("dev"), right: remote("deploy") });

  expect(phase("left")).toMatchObject({ tag: "connected", sftpId: "s1", cwd: "/srv/app", home: "/home/u" });
  expect(phase("right")).toMatchObject({ tag: "connected", sftpId: "s2", cwd: "/opt/app" });
  expect(h.panes.left.host).toEqual(remote("dev"));
  expect(h.bar!.shown).toEqual({ left: devToDeploy.left, right: devToDeploy.right });
});

test("a side already on the pair's host changes folder without reconnecting", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1").mockResolvedValueOnce("s2");
  render(<SFTPPage />);
  await act(async () => { h.panes.left.onPick(remote("dev")); });
  expect(phase("left")).toMatchObject({ sftpId: "s1", cwd: "/home/u" });

  await open(devToDeploy, { left: remote("dev"), right: remote("deploy") });

  expect(h.connectFileBackend).toHaveBeenCalledTimes(2);
  expect(h.sftpClose).not.toHaveBeenCalled();
  expect(phase("left")).toMatchObject({ tag: "connected", sftpId: "s1", cwd: "/srv/app", selected: [] });
  expect(phase("right")).toMatchObject({ tag: "connected", sftpId: "s2", cwd: "/opt/app" });
});

test("the last pair clicked wins on a connected side, whichever folder check answers first", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1");
  render(<SFTPPage />);
  await act(async () => { h.panes.left.onPick(remote("dev")); });
  await act(async () => { h.panes.right.onPick(local); });
  let release!: () => void;
  h.gates.set("/srv/app", new Promise<void>((r) => { release = r; }));
  const right = { kind: "local" as const, path: "/Users/me" };

  await open({ ...devToDeploy, right }, { left: remote("dev"), right: local });
  await open({ ...devToDeploy, id: "p2", left: { ...devToDeploy.left, path: "/srv/logs" }, right }, { left: remote("dev"), right: local });
  await act(async () => { release(); });

  expect(phase("left")).toMatchObject({ sftpId: "s1", cwd: "/srv/logs" });
});

test("a folder opened by hand while a pair's folder check is out stays open", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1").mockResolvedValueOnce("s2");
  render(<SFTPPage />);
  await act(async () => { h.panes.left.onPick(remote("dev")); });
  let release!: () => void;
  h.gates.set("/srv/app", new Promise<void>((r) => { release = r; }));

  await open(devToDeploy, { left: remote("dev"), right: remote("deploy") });
  await act(async () => { h.panes.left.onNavigate("/var/log"); });
  await act(async () => { release(); });

  expect(phase("left")).toMatchObject({ sftpId: "s1", cwd: "/var/log" });
});

test("a side showing another host is switched to the pair's", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s0").mockResolvedValueOnce("s1").mockResolvedValueOnce("s2");
  render(<SFTPPage />);
  await act(async () => { h.panes.left.onPick(remote("other")); });

  await open(devToDeploy, { left: remote("dev"), right: remote("deploy") });

  expect(h.sftpClose).toHaveBeenCalledWith("s0");
  expect(phase("left")).toMatchObject({ sftpId: "s1", cwd: "/srv/app" });
});

test("a saved folder that is gone leaves a connected side where it was, and a new one at home", async () => {
  h.missing = new Set(["/srv/app", "/opt/app"]);
  h.connectFileBackend.mockResolvedValueOnce("s1").mockResolvedValueOnce("s2");
  render(<SFTPPage />);
  await act(async () => { h.panes.left.onPick(remote("dev")); });
  await act(async () => { h.panes.left.onNavigate("/var/log"); });

  await open(devToDeploy, { left: remote("dev"), right: remote("deploy") });

  expect(phase("left")).toMatchObject({ sftpId: "s1", cwd: "/var/log" });
  expect(phase("right")).toMatchObject({ sftpId: "s2", cwd: "/home/u" });
});

test("this machine's side opens in the saved local folder", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1");
  render(<SFTPPage />);
  const pair: SavedPair = { ...devToDeploy, left: { kind: "local", path: "/Users/me/build" } };

  await open(pair, { left: local, right: remote("deploy") });

  expect(phase("left")).toMatchObject({ tag: "connected", sftpId: null, cwd: "/Users/me/build", home: "/Users/me" });
});

test("both sides are saved as a pair named after its hosts, ready to be renamed", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1");
  render(<SFTPPage />);
  expect(saveButton()).toMatchObject({ disabled: true, title: "fileTransfer.pairs.needsBothSides" });

  await act(async () => { h.panes.left.onPick(local); });
  await act(async () => { h.panes.right.onPick(remote("deploy")); });
  await act(async () => { h.panes.right.onNavigate("/opt/app"); });
  expect(saveButton()).toMatchObject({ disabled: false, title: "fileTransfer.pairs.save" });
  fireEvent.click(saveButton());

  const [saved] = savedPairs(useSftpPairsStore.getState().rows);
  expect(saved).toMatchObject({
    name: "fileTransfer.common.localMachine ↔ deploy",
    left: { kind: "local", path: "/Users/me", os: "macos" },
    right: { kind: "remote", connectionId: "deploy", path: "/opt/app" },
  });
  expect(saved.right).not.toHaveProperty("os");
  expect(h.bar!.renaming).toBe(saved.id);
  expect(saveButton()).toMatchObject({ disabled: true, title: "fileTransfer.pairs.alreadySaved" });
});

test("a team host on either side cannot be saved in a pair", async () => {
  h.teamIds = new Set(["deploy"]);
  h.connectFileBackend.mockResolvedValueOnce("s1");
  render(<SFTPPage />);
  await act(async () => { h.panes.left.onPick(local); });
  await act(async () => { h.panes.right.onPick(remote("deploy")); });

  expect(saveButton()).toMatchObject({ disabled: true, title: "fileTransfer.pairs.noTeamHosts" });
  fireEvent.click(saveButton());

  expect(savedPairs(useSftpPairsStore.getState().rows)).toEqual([]);
});

test("a pair opened in a secondary window connects that window's panes, not the main window's", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1").mockResolvedValueOnce("s2");
  const scope = createWindowScope("w2", document);
  try {
    render(<>
      <SFTPPage />
      <WorkspaceWindowContext.Provider value={scope}><SFTPPage /></WorkspaceWindowContext.Provider>
    </>);

    await act(async () => { h.windows.w2.bar!.onOpen(devToDeploy, { left: remote("dev"), right: remote("deploy") }); });

    expect(h.windows.w2.panes.left.phase).toMatchObject({ tag: "connected", sftpId: "s1", cwd: "/srv/app" });
    expect(h.windows.w2.panes.right.phase).toMatchObject({ tag: "connected", sftpId: "s2", cwd: "/opt/app" });
    expect(h.windows.main.panes.left.phase).toEqual({ tag: "picking" });
    expect(h.windows.main.panes.right.phase).toEqual({ tag: "picking" });
    expect(h.windows.main.bar!.shown).toBeNull();
  } finally {
    cleanup();
    disposeWindowScope("w2");
  }
});

const { left, right } = devToDeploy;

test("a pair asked for from another screen opens in both panes, once", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1").mockResolvedValueOnce("s2");
  render(<SFTPPage />);

  await act(async () => { useUIStore.getState().openSftpPair({ pair: { left, right }, hosts: { left: remote("dev"), right: remote("deploy") } }); });

  expect(phase("left")).toMatchObject({ tag: "connected", sftpId: "s1", cwd: "/srv/app" });
  expect(phase("right")).toMatchObject({ tag: "connected", sftpId: "s2", cwd: "/opt/app" });
  expect(h.connectFileBackend).toHaveBeenCalledTimes(2);
  expect(useUIStore.getState().pendingSftpPair).toBeNull();
});

test("a first host asked for alone opens on the left and frees the right for a pick", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1").mockResolvedValueOnce("s2");
  render(<SFTPPage />);
  await act(async () => { h.panes.right.onPick(remote("deploy")); });
  const first = remote("dev");
  if (first.kind !== "remote") throw new Error("unreachable");

  await act(async () => { useUIStore.getState().openSftpPair({ first: first.connection }); });

  expect(h.panes.left.host).toEqual(first);
  expect(phase("left")).toMatchObject({ tag: "connected", sftpId: "s2" });
  expect(h.panes.right.host).toBeNull();
  expect(phase("right")).toEqual({ tag: "picking" });
});

test("a pair without folders keeps the folder of a side already on its host", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1");
  render(<SFTPPage />);
  await act(async () => { h.panes.left.onPick(remote("dev")); });
  await act(async () => { h.panes.left.onNavigate("/etc"); });

  await act(async () => {
    useUIStore.getState().openSftpPair({ pair: { left: { ...left, path: "" }, right: { kind: "local", path: "" } }, hosts: { left: remote("dev"), right: local } });
  });

  expect(phase("left")).toMatchObject({ sftpId: "s1", cwd: "/etc" });
  expect(phase("right")).toMatchObject({ tag: "connected", cwd: "/Users/me" });
});

test("two connected sides become the latest recent pair, which follows their folders", async () => {
  h.connectFileBackend.mockResolvedValueOnce("s1").mockResolvedValueOnce("s2");
  render(<SFTPPage />);
  await act(async () => { h.panes.left.onPick(remote("dev")); });
  expect(useRecentPairsStore.getState().rows).toEqual([]);

  await act(async () => { h.panes.right.onPick(remote("deploy")); });
  await act(async () => { h.panes.right.onNavigate("/opt/next"); });

  expect(useRecentPairsStore.getState().rows).toEqual([{ left: { ...left, path: "/home/u" }, right: { ...right, path: "/opt/next" } }]);
});
