// @vitest-environment jsdom
import { test, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  closedIds: [] as string[],
  tombstoneReason: "closed" as "closed" | "gone",
  reconnect: vi.fn(async () => undefined),
  restoreSessions: vi.fn(),
  removeSession: vi.fn(),
  hydrate: vi.fn(),
  resumeIfStranded: vi.fn(),
  spawnLocalConnection: vi.fn(async () => {}),
  spawnLocalSession: vi.fn(async () => {}),
  settleLocalSpawn: vi.fn(async (_id: string, spawn: Promise<unknown>) => { await spawn; }),
  savedConnection: null as { id: string; connection_type: string; local?: unknown } | null,
  snapshot: {
    version: 1,
    sessions: [{ id: "s1", connectionId: "c1", connectionName: "host", title: "deploy", type: "ssh", persist: true, cwd: undefined as string | undefined }],
    layout: { splitTabs: [], activeSplitTabId: null, splitTabActive: false, titlebarOrder: [] },
    activeSessionId: "s1",
  },
}));

vi.mock("./workspaceSnapshotStore", () => ({
  readWorkspaceSnapshot: () => h.snapshot,
  clearWorkspaceSnapshot: vi.fn(),
  startWorkspaceSnapshotSync: vi.fn(),
}));
vi.mock("./toggleSettingsStore", () => ({ getToggle: () => true }));
vi.mock("./liveSessionManifestCore", () => ({
  resolveRemoteSessions: () => ({ closedIds: h.closedIds }),
  tombstoneReason: () => h.tombstoneReason,
}));
vi.mock("./crossDeviceSessionsStore", () => ({
  useCrossDeviceSessionsStore: { getState: () => ({ manifests: {}, tombstones: {} }) },
}));
vi.mock("./sessionStore", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: [],
      restoreSessions: h.restoreSessions,
      removeSession: h.removeSession,
      reconnect: h.reconnect,
      markConnected: vi.fn(),
      markError: vi.fn(),
    }),
  },
  spawnLocalConnection: h.spawnLocalConnection,
  spawnLocalSession: h.spawnLocalSession,
  settleLocalSpawn: h.settleLocalSpawn,
}));
vi.mock("./connectionStore", () => ({
  findAnyConnection: (id: string) => (h.savedConnection?.id === id ? h.savedConnection : undefined),
}));
vi.mock("./reconnectBackoff", () => ({ resumeIfStranded: h.resumeIfStranded }));
vi.mock("./layoutStore", () => ({
  useLayoutStore: { getState: () => ({ splitTabs: [], hydrate: h.hydrate, removeSession: h.removeSession }) },
  getPaneSessionIds: () => [],
}));
vi.mock("./uiStore", () => ({
  useUIStore: { getState: () => ({ setActiveNav: vi.fn(), setSidebarOpen: vi.fn() }) },
}));
vi.mock("@/services/local", () => ({ localConnect: vi.fn(async () => undefined) }));
vi.mock("@/hooks/useTerminal", () => ({ setRestoreScrollOffset: vi.fn() }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 250));

beforeEach(() => {
  vi.clearAllMocks();
  h.closedIds = [];
  h.tombstoneReason = "closed";
  vi.resetModules(); // workspaceRestore is one-shot per module instance
});

afterEach(async () => {
  const { resolveLoginSync } = await import("@/services/loginSyncGate");
  resolveLoginSync();
});

/**
 * A switch lands here with the config dir wiped: reconnecting before the cloud
 * pull refills it finds no connection and errors every restored tab.
 */
test("reconnect waits for the replace-sync that refills the wiped config dir", async () => {
  const { setLoginSyncPending, resolveLoginSync } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending({ replace: true });

  const restored = restoreWorkspaceOnLaunch();
  await flush();

  expect(h.restoreSessions).toHaveBeenCalled(); // tabs paint immediately
  expect(h.reconnect).not.toHaveBeenCalled();

  resolveLoginSync();
  await restored;
  expect(h.reconnect).toHaveBeenCalledWith("s1", { restore: true, joinShared: true, createIfGone: true });
});

test("a normal launch reconnects without waiting on sync", async () => {
  const { setLoginSyncPending } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending(); // merge-mode: the local cache is already on disk

  await restoreWorkspaceOnLaunch();

  expect(h.reconnect).toHaveBeenCalledWith("s1", { restore: true, joinShared: true, createIfGone: true });
});

test("a restored tab comes back under the name the user gave it", async () => {
  const { setLoginSyncPending } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending();

  await restoreWorkspaceOnLaunch();

  expect(h.restoreSessions).toHaveBeenCalledWith(
    [expect.objectContaining({ id: "s1", title: "deploy" })],
    "s1",
  );
});

test("a restored ssh tab the launch could not reach is handed to the reconnect loop", async () => {
  const { setLoginSyncPending } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending();

  await restoreWorkspaceOnLaunch();

  expect(h.resumeIfStranded).toHaveBeenCalledWith("s1", { restore: true });
});

test("a restored ssh tab passes its snapshot directory to the dial", async () => {
  const { setLoginSyncPending } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending();
  const saved = h.snapshot.sessions;
  h.snapshot.sessions = [{ ...saved[0], cwd: "/srv/app" }];
  try {
    await restoreWorkspaceOnLaunch();
  } finally {
    h.snapshot.sessions = saved;
  }
  expect(h.reconnect).toHaveBeenCalledWith("s1", {
    restore: true, joinShared: true, createIfGone: true, initialCwd: "/srv/app",
  });
});

test("a session closed on purpose on another device is dropped at launch", async () => {
  const { setLoginSyncPending } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending();
  h.closedIds = ["s1"];
  h.tombstoneReason = "closed";
  await restoreWorkspaceOnLaunch();
  expect(h.removeSession).toHaveBeenCalledWith("s1");
  expect(h.reconnect).not.toHaveBeenCalled();
});

test("a gone tombstone still lets restore recreate the shell", async () => {
  const { setLoginSyncPending } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending();
  h.closedIds = ["s1"];
  h.tombstoneReason = "gone";
  await restoreWorkspaceOnLaunch();
  expect(h.removeSession).not.toHaveBeenCalled();
  expect(h.reconnect).toHaveBeenCalledWith("s1", expect.objectContaining({ createIfGone: true }));
});

test("a restored remote desktop tab dials again, outside the ssh reconnect loop", async () => {
  const { setLoginSyncPending } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending();
  const ssh = h.snapshot.sessions;
  h.snapshot.sessions = [{ id: "d1", connectionId: "c2", connectionName: "lab", title: "", type: "desktop", persist: false, cwd: undefined as string | undefined }];
  try {
    await restoreWorkspaceOnLaunch();
  } finally {
    h.snapshot.sessions = ssh;
  }

  expect(h.restoreSessions).toHaveBeenCalledWith([expect.objectContaining({ id: "d1", type: "desktop", status: "connecting" })], "s1");
  expect(h.reconnect).toHaveBeenCalledWith("d1");
  expect(h.resumeIfStranded).not.toHaveBeenCalled();
});

test("a restored local terminal uses its saved connection settings and current directory", async () => {
  const { setLoginSyncPending } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending();
  const sessions = h.snapshot.sessions;
  h.snapshot.sessions = [{ id: "l1", connectionId: "c-local", connectionName: "tmux first", title: "", type: "local", persist: false, cwd: "~/work" }];
  h.savedConnection = { id: "c-local", connection_type: "local", local: { shell: "/bin/zsh", startup_command: "tmux attach -t first" } };
  try {
    await restoreWorkspaceOnLaunch();
  } finally {
    h.snapshot.sessions = sessions;
    h.savedConnection = null;
  }

  expect(h.spawnLocalConnection).toHaveBeenCalledWith(
    "l1",
    expect.objectContaining({ id: "c-local", connection_type: "local" }),
    "~/work",
  );
  expect(h.spawnLocalSession).not.toHaveBeenCalled();
  expect(h.settleLocalSpawn).toHaveBeenCalledWith("l1", expect.any(Promise));
});

test("a restored local session whose saved host is gone does not fall back to its old shell", async () => {
  const { setLoginSyncPending } = await import("@/services/loginSyncGate");
  const { restoreWorkspaceOnLaunch } = await import("./workspaceRestore");
  setLoginSyncPending();
  const sessions = h.snapshot.sessions;
  h.snapshot.sessions = [{ id: "l2", connectionId: "deleted-host", connectionName: "gone", title: "", type: "local", persist: false, cwd: "/tmp" }];
  h.savedConnection = null;
  try {
    await restoreWorkspaceOnLaunch();
  } finally {
    h.snapshot.sessions = sessions;
  }

  expect(h.spawnLocalConnection).not.toHaveBeenCalled();
  expect(h.spawnLocalSession).not.toHaveBeenCalled();
  expect(h.settleLocalSpawn).toHaveBeenCalledWith("l2", expect.any(Promise));
});
