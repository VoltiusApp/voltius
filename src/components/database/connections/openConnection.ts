// Opening saved database profiles, including their SSH route. Shared by the
// connection library, the explorer's database switcher and the discovery dialog.
import i18n from "i18next";
import { connect, type DatabaseSession } from "@/lib/database/client";
import { identityPassword } from "@/lib/database/identities";
import type { SavedConnection } from "@/lib/database/profiles";
import { useSessionStore } from "@/stores/sessionStore";
import { findAnyConnection } from "@/stores/connectionStore";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import type { TerminalSession } from "@/types";
import { databaseKey, metaOf } from "./meta";
import { rememberRecent } from "./recent";

export { engineIcon, environmentColor } from "./engines";

/** How long an SSH route may take to come up before opening fails. */
export const SSH_ROUTE_TIMEOUT_MS = 45_000;

/** No password is saved or resolvable and none was given. */
export class PasswordRequiredError extends Error {
  constructor(message = i18n.t("database.connections.errors.passwordRequired")) {
    super(message);
    this.name = "PasswordRequiredError";
  }
}

export type OpenStep = { kind: "ssh"; host: string } | { kind: "database" };

export interface OpenSavedOptions {
  password?: string;
  writable?: boolean;
  databaseOverride?: string;
  /** Progress for the UI: the SSH route is connecting, then the database. */
  onProgress?: (step: OpenStep) => void;
}

export function sshHostName(connectionId: string): string {
  const host = findAnyConnection(connectionId);
  return host ? connectionDisplayName(host) : connectionId;
}

function routeSession(connectionId: string, status: TerminalSession["status"]) {
  return useSessionStore
    .getState()
    .sessions.find((s) => s.type === "ssh" && s.connectionId === connectionId && s.status === status);
}

function routeError(key: string, host: string, detail?: string) {
  return new Error(i18n.t("database.connections.route." + key, { host, detail, seconds: SSH_ROUTE_TIMEOUT_MS / 1000 }));
}

/** Resolves once `sessionId` is connected; rejects when it fails, closes or the deadline passes. */
function waitConnected(sessionId: string, deadline: number, host: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    const timer = setTimeout(() => finish(routeError("timeout", host)), Math.max(0, deadline - Date.now()));
    function finish(error?: Error) {
      clearTimeout(timer);
      unsubscribe();
      if (error) reject(error);
      else resolve(sessionId);
    }
    function check(sessions: TerminalSession[]) {
      const session = sessions.find((s) => s.id === sessionId);
      if (!session) return finish(routeError("closed", host));
      if (session.status === "connected") return finish();
      if (session.status === "error" || session.status === "disconnected")
        return finish(routeError("failed", host, session.errorMessage ?? ""));
    }
    unsubscribe = useSessionStore.subscribe((state) => check(state.sessions));
    check(useSessionStore.getState().sessions);
  });
}

function withDeadline<T>(promise: Promise<T>, deadline: number, host: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(routeError("timeout", host)), Math.max(0, deadline - Date.now()));
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(routeError("failed", host, error instanceof Error ? error.message : String(error)));
      },
    );
  });
}

/**
 * Returns a connected SSH session for the saved host, opening one in the
 * background (without taking the user's tab) when none is connected yet.
 */
export async function ensureSshSession(connectionId: string, timeoutMs = SSH_ROUTE_TIMEOUT_MS): Promise<string> {
  const ready = routeSession(connectionId, "connected");
  if (ready) return ready.id;
  if (!findAnyConnection(connectionId)) throw routeError("missing", connectionId);
  const host = sshHostName(connectionId);
  const deadline = Date.now() + timeoutMs;
  const pending = routeSession(connectionId, "connecting");
  const sessionId = pending
    ? pending.id
    : await withDeadline(useSessionStore.getState().connect(connectionId, { background: true }), deadline, host);
  return waitConnected(sessionId, deadline, host);
}

async function savedPassword(row: SavedConnection, entered: string | undefined): Promise<string> {
  if (row.profile.engine === "sqlite") return "";
  if (row.identityId) return identityPassword(row.scope, row.identityId);
  if (row.hasPassword) return "";
  if (entered !== undefined) return entered;
  throw new PasswordRequiredError();
}

/**
 * Opens a saved profile: resolves vault password/identity, auto-connects the SSH
 * route in the background if needed and honors `meta.readOnly`. Throws
 * PasswordRequiredError when no password is stored/available and `password` is
 * not given.
 */
export async function openSavedConnection(
  row: SavedConnection,
  options: OpenSavedOptions = {},
): Promise<DatabaseSession> {
  const password = await savedPassword(row, options.password);
  const writable = !metaOf(row).readOnly && (options.writable ?? true);
  let ssh = "";
  if (row.profile.engine !== "sqlite" && row.sshHost) {
    options.onProgress?.({ kind: "ssh", host: sshHostName(row.sshHost) });
    ssh = await ensureSshSession(row.sshHost);
  }
  options.onProgress?.({ kind: "database" });
  const session = await connect(row.profile, password, ssh, writable, row, {
    databaseOverride: options.databaseOverride,
  });
  if (!session) throw new Error(i18n.t("database.connections.errors.notOpened"));
  rememberRecent(databaseKey(row));
  return session;
}
