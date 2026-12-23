import { readWindowView, readTerminalWindows, type WindowView, type SavedTerminalWindow } from "./terminalWindowState.ts";

// Pure logic for the workspace snapshot: building it from store state and
// validating it back at launch. No zustand/tauri/"@/" imports so it runs
// under plain node (`node --experimental-strip-types`), matching the
// reconnectBackoffCore testing pattern. Types here are structural mirrors
// of the app types (TerminalSession, SerialConnectParams, SplitTab) —
// the stores adapt at the boundary.

export const SNAPSHOT_VERSION = 1;

/** Structural mirror of SerialConnectParams (src/types). */
export interface SnapshotSerialConfig {
  sessionId: string;
  port: string;
  baud: number;
  dataBits?: number;
  parity?: string;
  stopBits?: number;
  flowControl?: string;
}

const SNAPSHOT_TYPES = ["ssh", "local", "serial", "telnet", "web", "desktop"] as const;
const isSnapshotType = (type: unknown): type is SnapshotSession["type"] => (SNAPSHOT_TYPES as readonly unknown[]).includes(type);

export interface SnapshotSession {
  /** ORIGINAL session UUID — the tmux key voltius_<id> derives from it. */
  id: string;
  type: (typeof SNAPSHOT_TYPES)[number];
  connectionId: string;
  connectionName: string;
  /** User-given tab name, so a rename survives a restart. */
  title?: string;
  /** Whether persistence (tmux/screen) was active when it connected. */
  persist: boolean;
  cwd?: string;
  localShell?: string;
  serialConfig?: SnapshotSerialConfig;
  /** Web tabs only: the page the tab shows. */
  webUrl?: string;
  encoding?: string;
  /** Lines the viewport was scrolled up from the live prompt (baseY - viewportY)
   * when snapshotted. Omitted when 0 (at bottom). Re-applied best-effort after
   * history replay; the rebuilt buffer wraps differently so it's approximate. */
  scrollLinesFromBottom?: number;
  locked?: boolean;
}

/** Opaque layout payload. splitTabs holds layoutStore SplitTab objects;
 * the core only checks shape, layoutStore.hydrate() consumes them. */
export interface SnapshotLayout {
  splitTabs: unknown[];
  activeSplitTabId: string | null;
  splitTabActive: boolean;
  titlebarOrder: string[];
  pinnedKeys?: string[];
}

export interface WorkspaceSnapshot {
  version: number;
  savedAt: string;
  activeSessionId: string | null;
  layout: SnapshotLayout;
  sessions: SnapshotSession[];
  windows?: SavedTerminalWindow[];
  mainView?: WindowView;
}

/** Structural superset of TerminalSession accepted as build input. */
export interface SessionInput {
  id: string;
  type: string;
  connectionId: string;
  connectionName: string;
  title?: string;
  persist?: boolean;
  encoding?: string;
  localShell?: string;
  localCommand?: unknown;
  serialConfig?: SnapshotSerialConfig;
  webUrl?: string;
  containerExec?: unknown;
  locked?: boolean;
}

/** A session can be restored when it's a plain ssh/local/serial/telnet/web/desktop tab.
 * Multiplayer views, docker/lxc exec tabs (their parent session id would be
 * stale), and ephemeral serial tabs that never got a config are skipped. */
export function isSnapshotable(s: SessionInput): boolean {
  if (!isSnapshotType(s.type)) return false;
  if (s.containerExec) return false;
  // A local command tab (local sftp) has no args to restore into; reopening it
  // as a plain shell would be wrong.
  if (s.localCommand) return false;
  if (s.type === "web" && !s.webUrl) return false;
  if (s.type === "serial" && !s.serialConfig) return false;
  return true;
}

export function buildSnapshot(input: {
  sessions: SessionInput[];
  cwds: Record<string, string>;
  scrollOffsets?: Record<string, number>;
  layout: SnapshotLayout;
  activeSessionId: string | null;
  windows?: SavedTerminalWindow[];
  mainView?: WindowView;
  now?: Date;
  isTeamConnection?: (connectionId: string) => boolean;
}): WorkspaceSnapshot {
  const sessions = input.sessions.filter((s) => isSnapshotable(s) && !input.isTeamConnection?.(s.connectionId)).map((s): SnapshotSession => {
    const offset = input.scrollOffsets?.[s.id] ?? 0;
    return {
      id: s.id,
      type: s.type as SnapshotSession["type"],
      connectionId: s.connectionId,
      connectionName: s.connectionName,
      title: s.title,
      persist: s.persist ?? false,
      cwd: input.cwds[s.id],
      localShell: s.localShell,
      serialConfig: s.serialConfig,
      ...(s.type === "web" ? { webUrl: s.webUrl } : {}),
      encoding: s.encoding,
      ...(offset > 0 ? { scrollLinesFromBottom: offset } : {}),
      ...(s.locked ? { locked: true } : {}),
    };
  });
  const ids = new Set(sessions.map((s) => s.id));
  const windows = readTerminalWindows(input.windows, ids);
  return {
    ...(windows.length > 0 && { windows }),
    ...(input.mainView && { mainView: input.mainView }),
    version: SNAPSHOT_VERSION,
    savedAt: (input.now ?? new Date()).toISOString(),
    activeSessionId:
      input.activeSessionId && ids.has(input.activeSessionId) ? input.activeSessionId : null,
    layout: {
      ...input.layout,
      splitTabs: [...input.layout.splitTabs],
      titlebarOrder: [...input.layout.titlebarOrder],
      pinnedKeys: [...(input.layout.pinnedKeys ?? [])],
    },
    sessions,
  };
}

function isValidSession(x: unknown): x is SnapshotSession {
  if (!x || typeof x !== "object") return false;
  const s = x as SnapshotSession;
  return (
    typeof s.id === "string" &&
    typeof s.connectionId === "string" &&
    typeof s.connectionName === "string" &&
    isSnapshotType(s.type)
  );
}

/** Validate a raw (rehydrated) snapshot. Returns null when the whole
 * snapshot must be discarded (unknown version, malformed structure);
 * silently drops individual malformed session entries. */
export function parseSnapshot(raw: unknown): WorkspaceSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<WorkspaceSnapshot>;
  if (s.version !== SNAPSHOT_VERSION) return null;
  if (!Array.isArray(s.sessions)) return null;
  const layout = s.layout as SnapshotLayout | undefined;
  if (
    !layout ||
    typeof layout !== "object" ||
    !Array.isArray(layout.splitTabs) ||
    !Array.isArray(layout.titlebarOrder)
  ) {
    return null;
  }
  const sessions = s.sessions.filter(isValidSession);
  const knownKeys = new Set([
    ...sessions.map((x) => `session:${x.id}`),
    ...layout.splitTabs.flatMap((tab) => (tab && typeof (tab as { id?: unknown }).id === "string" ? [`split:${(tab as { id: string }).id}`] : [])),
  ]);
  const windows = readTerminalWindows(s.windows, new Set(sessions.map((x) => x.id)));
  const mainView = readWindowView(s.mainView);
  return {
    ...(windows.length > 0 && { windows }),
    ...(mainView && { mainView }),
    version: SNAPSHOT_VERSION,
    savedAt: typeof s.savedAt === "string" ? s.savedAt : "",
    activeSessionId: typeof s.activeSessionId === "string" ? s.activeSessionId : null,
    layout: {
      splitTabs: layout.splitTabs,
      activeSplitTabId: typeof layout.activeSplitTabId === "string" ? layout.activeSplitTabId : null,
      splitTabActive: layout.splitTabActive === true,
      titlebarOrder: layout.titlebarOrder.filter((k): k is string => typeof k === "string"),
      pinnedKeys: (Array.isArray(layout.pinnedKeys) ? layout.pinnedKeys : []).filter((k): k is string => typeof k === "string" && knownKeys.has(k)),
    },
    sessions: sessions.map((x) => ({
      ...x,
      locked: x.locked === true,
      title: typeof x.title === "string" ? x.title : undefined,
      persist: x.persist === true,
      scrollLinesFromBottom:
        typeof x.scrollLinesFromBottom === "number" && x.scrollLinesFromBottom > 0
          ? Math.floor(x.scrollLinesFromBottom)
          : undefined,
    })),
  };
}
