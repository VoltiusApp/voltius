import { create } from "zustand";
import i18n from "@/i18n";
import { invoke } from "@/lib/invoke";
import { dockerEngineFor } from "@/services/dockerEngine";
import { sftpClose, sftpCanonicalize, sftpOpen, fsHomeDir } from "@/services/sftp";
import type { TerminalSession } from "@/types";
import { describeError } from "@/services/backendErrors";

// Per-session SFTP connection state for the right-panel SFTP tab. Independent
// of SFTPPage's own connections so opening the panel never disturbs an
// in-progress SFTPPage transfer (and vice versa).
//
// Lifecycle: opened lazily when the tab first views a session; closed when
// the owning session is disconnected or removed (wired in sessionStore).

export type PanelSftpState =
  | { tag: "idle" }
  | { tag: "connecting" }
  | { tag: "connected"; sftpId: string | null; isLocal: boolean; cwd: string; homeCwd: string; followCwd: boolean; expanded?: string[] }
  | { tag: "error"; message: string };

interface PanelSftpStore {
  sessions: Record<string, PanelSftpState>;
  ensureConnected: (session: TerminalSession) => Promise<void>;
  setCwd: (sessionId: string, cwd: string) => void;
  setFollowCwd: (sessionId: string, follow: boolean) => void;
  /** Opens or closes a folder in the panel's tree view. */
  toggleExpanded: (sessionId: string, path: string) => void;
  closeSession: (sessionId: string) => void;
}

type Connected = Extract<PanelSftpState, { tag: "connected" }>;

function patchConnected(s: PanelSftpStore, sessionId: string, patch: (cur: Connected) => Partial<Connected> | null): PanelSftpStore | Pick<PanelSftpStore, "sessions"> {
  const cur = s.sessions[sessionId];
  const change = cur?.tag === "connected" ? patch(cur) : null;
  return change ? { sessions: { ...s.sessions, [sessionId]: { ...(cur as Connected), ...change } } } : s;
}

export const usePanelSftpStore = create<PanelSftpStore>((set, get) => ({
  sessions: {},

  ensureConnected: async (session) => {
    const existing = get().sessions[session.id];
    if (existing && (existing.tag === "connecting" || existing.tag === "connected")) return;

    const markConnected = (sftpId: string | null, cwd: string) =>
      set((s) => ({
        sessions: { ...s.sessions, [session.id]: { tag: "connected", sftpId, isLocal: sftpId === null, cwd, homeCwd: cwd, followCwd: true } },
      }));

    set((s) => ({ sessions: { ...s.sessions, [session.id]: { tag: "connecting" } } }));

    try {
      if (session.type === "local") {
        markConnected(null, await fsHomeDir());
        return;
      }

      const exec = session.containerExec;
      if (session.type !== "ssh" || exec?.kind === "kubernetes") {
        set((s) => ({ sessions: { ...s.sessions, [session.id]: { tag: "error", message: i18n.t("terminal.sftp.notSupportedForSessionType") } } }));
        return;
      }

      // Container exec sessions run sftp-server inside the container, on the tab's own connection.
      if (exec) {
        const sftpId = exec.kind === "docker"
          ? await invoke<string>("docker_sftp_open", { sessionId: session.id, containerId: exec.containerId, engine: dockerEngineFor(session.connectionId) ?? null })
          : await invoke<string>("proxmox_lxc_sftp_open", { sessionId: session.id, vmid: exec.vmid });
        markConnected(sftpId, await sftpCanonicalize(sftpId, "."));
        return;
      }

      // Ride the terminal's already-authenticated SSH connection. Dialing a
      // second one for saved connections cost an extra auth and, worse, gave the
      // panel a handle nothing swaps on reconnect (sftp/mod.rs own_cell): after
      // a sleep the terminal came back while the panel stayed pinned to the dead
      // link, failing every operation with "Channel send error" until restart.
      // sftp_open hands over the session's live handle cell instead.
      const sftpId = await sftpOpen(session.id);
      markConnected(sftpId, await sftpCanonicalize(sftpId, "."));
    } catch (e) {
      set((s) => ({ sessions: { ...s.sessions, [session.id]: { tag: "error", message: describeError(e, i18n.t) } } }));
    }
  },

  setCwd: (sessionId, cwd) => set((s) => patchConnected(s, sessionId, (cur) => (cur.cwd === cwd ? null : { cwd }))),

  setFollowCwd: (sessionId, follow) => set((s) => patchConnected(s, sessionId, (cur) => (cur.followCwd === follow ? null : { followCwd: follow }))),

  toggleExpanded: (sessionId, path) => set((s) => patchConnected(s, sessionId, (cur) => {
    const open = cur.expanded ?? [];
    return { expanded: open.includes(path) ? open.filter((p) => p !== path) : [...open, path] };
  })),

  closeSession: (sessionId) => {
    const cur = get().sessions[sessionId];
    if (cur?.tag === "connected" && cur.sftpId) {
      sftpClose(cur.sftpId).catch(() => {});
    }
    set((s) => {
      if (!(sessionId in s.sessions)) return s;
      const next = { ...s.sessions };
      delete next[sessionId];
      return { sessions: next };
    });
  },
}));
