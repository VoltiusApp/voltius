import {
  readWorkspaceSnapshot,
  clearWorkspaceSnapshot,
  startWorkspaceSnapshotSync,
} from "./workspaceSnapshotStore";
import { getToggle } from "./toggleSettingsStore";
import { resolveRemoteSessions, tombstoneReason } from "./liveSessionManifestCore";
import { useCrossDeviceSessionsStore } from "./crossDeviceSessionsStore";
import { useSessionStore, settleLocalSpawn, spawnLocalConnection, spawnLocalSession } from "./sessionStore";
import { findAnyConnection } from "./connectionStore";
import { resumeIfStranded } from "./reconnectBackoff";
import { useLayoutStore, getPaneSessionIds, type SplitTab } from "./layoutStore";
import { useUIStore } from "./uiStore";
import { applyWindowView } from "./workspaceWindowView";
import { inBackground } from "@/services/authPrompt";
import { isReplaceSyncPending, whenLoginSyncSettled } from "@/services/loginSyncGate";
import { setRestoreScrollOffset } from "@/hooks/useTerminal";
import i18n from "@/i18n";
import type { SerialConnectParams, TerminalSession } from "@/types";
import type { SnapshotSession } from "./workspaceSnapshotCore";

function toTerminalSession(s: SnapshotSession): TerminalSession {
  return {
    id: s.id,
    connectionId: s.connectionId,
    connectionName: s.connectionName,
    title: s.title,
    // A web tab has nothing to connect: its page loads when the tab is shown.
    status: s.type === "web" ? "connected" : "connecting",
    persist: s.persist,
    // Snapshot sessions existed on the host: reconnects must attach, not create.
    everConnected: true,
    type: s.type,
    encoding: s.encoding,
    localShell: s.localShell,
    localFallbackCwd: s.type === "local" ? s.cwd : undefined,
    serialConfig: s.serialConfig as SerialConnectParams | undefined,
    webUrl: s.webUrl,
    locked: s.locked,
  };
}

/** Two animation frames + a grace delay: lets React mount the (invisible)
 * terminal views and their async tauri `listen()` output subscriptions
 * register before reconnect output — including history replay — flows. */
function waitForTerminalMount(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 150)));
  });
}

let ran = false;

/**
 * One-shot launch restore. Always ends by starting the snapshot sync —
 * never before the restore decision, so the boot-empty session store can't
 * clobber the snapshot we're about to read.
 */
export async function restoreWorkspaceOnLaunch(): Promise<void> {
  if (ran) return;
  ran = true;

  if (!getToggle("restore-workspace")) {
    clearWorkspaceSnapshot();
    startWorkspaceSnapshotSync();
    return;
  }

  const snapshot = readWorkspaceSnapshot();
  if (!snapshot || (!snapshot.sessions.length && !snapshot.windows?.length && !snapshot.mainView) || useSessionStore.getState().sessions.length > 0) {
    startWorkspaceSnapshotSync();
    return;
  }

  // 1. Tabs + layout reappear immediately, all "connecting".
  useSessionStore
    .getState()
    .restoreSessions(snapshot.sessions.map(toTerminalSession), snapshot.activeSessionId);
  useLayoutStore.getState().hydrate({
    splitTabs: snapshot.layout.splitTabs as SplitTab[],
    activeSplitTabId: snapshot.layout.activeSplitTabId,
    splitTabActive: snapshot.layout.splitTabActive,
    titlebarOrder: snapshot.layout.titlebarOrder,
    pinnedKeys: snapshot.layout.pinnedKeys,
  });

  // Prune layout leaves whose sessions weren't snapshotable (e.g. a
  // multiplayer pane inside a split).
  const restoredIds = new Set(snapshot.sessions.map((s) => s.id));
  const layout = useLayoutStore.getState();
  for (const tab of layout.splitTabs) {
    for (const sid of getPaneSessionIds(tab.root)) {
      if (!restoredIds.has(sid)) useLayoutStore.getState().removeSession(sid);
    }
  }

  useUIStore.getState().setActiveNav("terminal");
  useUIStore.getState().setSidebarOpen(false);

  if (snapshot.windows?.length) {
    const { restoreTerminalWindows } = await import("@/services/terminalWindows");
    await restoreTerminalWindows(snapshot.windows);
  }

  if (snapshot.mainView) applyWindowView(snapshot.mainView);

  // 2. Wait for terminals to mount, then track state changes from here on.
  await waitForTerminalMount();
  startWorkspaceSnapshotSync();

  // 3. An account switch reaches this point with a wiped config dir: the
  // connections and secrets these sessions need are still on their way down
  // from the cloud. Reconnecting now would find no connection at all and error
  // every restored tab, so wait for the pull that refills them. A normal launch
  // reads its cache from disk and never waits here.
  if (isReplaceSyncPending()) await whenLoginSyncSettled();

  // 4. Reconnect everything in parallel. Persistent SSH re-attaches its tmux
  // (same session id → same key) and replays history (restore flag). Vault
  // unlock happens lazily inside credential resolution; failures land in the
  // existing per-session error overlay (retry affordances included).
  const { reconnect } = useSessionStore.getState();
  for (const s of snapshot.sessions) {
    if (s.scrollLinesFromBottom) setRestoreScrollOffset(s.id, s.scrollLinesFromBottom);
  }

  // Cross-device: a cached remote tombstone means the session's multiplexer
  // was killed — drop it instead of restoring a dead tab. (Attach-only
  // reconnects also catch this server-side; the tombstone just saves a probe.)
  const cds = useCrossDeviceSessionsStore.getState();
  const manifests = Object.values(cds.manifests);
  const myDeviceId = localStorage.getItem("voltius.device_id") ?? "";
  const { closedIds } = resolveRemoteSessions({
    manifests,
    myDeviceId,
    myTombstones: cds.tombstones,
    myOpenSessionIds: snapshot.sessions.map((s) => s.id),
  });
  // A "gone" tombstone still lets restore recreate the shell under a fresh id.
  const closed = new Set(
    closedIds.filter((id) => tombstoneReason(id, cds.tombstones, manifests, myDeviceId) === "closed"),
  );
  for (const id of closed) useSessionStore.getState().removeSession(id);

  await Promise.allSettled(
    snapshot.sessions.map(async (s) => {
      if (closed.has(s.id)) return; // killed on another device
      if (s.type === "web") return;
      if (s.type === "desktop" || s.type === "telnet") {
        await inBackground(s.id, () => reconnect(s.id));
      } else if (s.type === "ssh" || s.type === "serial") {
        const cwd = s.cwd ? { initialCwd: s.cwd } : {};
        await inBackground(s.id, () =>
          reconnect(s.id, { restore: s.persist, joinShared: true, createIfGone: true, ...cwd }),
        );
        // Launched offline, the `online` event may never come: the loop must own the retry.
        resumeIfStranded(s.id, { restore: s.persist, ...cwd });
      } else {
        const savedHost = !!s.connectionId && s.connectionId !== "local";
        const connection = savedHost ? findAnyConnection(s.connectionId) : undefined;
        await settleLocalSpawn(
          s.id,
          savedHost
            ? connection?.connection_type === "local"
              ? spawnLocalConnection(s.id, connection, s.cwd)
              : Promise.reject(new Error(i18n.t("common.error.connectionConfigNotFound")))
            : spawnLocalSession(s.id, { shell: s.localShell, cwd: s.cwd, shellIntegration: getToggle("shell-integration") }),
        );
      }
    }),
  );
}
