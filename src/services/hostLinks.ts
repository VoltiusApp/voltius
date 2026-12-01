import { invoke } from "@/lib/invoke";
import { listen } from "@tauri-apps/api/event";
import i18n from "@/i18n";
import { useUIStore } from "@/stores/uiStore";
import { useAppLockStore } from "@/stores/appLockStore";
import { appToast } from "@/services/appToast";
import { requestHostConnect } from "@/services/launcherShortcuts";
import { launchHost } from "@/services/launch";
import { usePendingHostOpen } from "@/hooks/usePendingHostOpen";
import type { Connection } from "@/types";

const USER_RE = /^(?!-)[A-Za-z0-9._-]{1,64}$/;
const HOST_RE = /^(?:\[[0-9a-f:.]+\]|(?!-)[A-Za-z0-9.-]{1,253})$/i;

/** `ssh://[user@]host[:port]` as quick-connect text, or null; a password in the link is dropped. */
export function sshUrlToQuickConnect(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol.toLowerCase() !== "ssh:") return null;
  const host = parsed.hostname;
  if (!host || !HOST_RE.test(host)) return null;
  let user = "";
  try {
    user = decodeURIComponent(parsed.username).split(";")[0];
  } catch {
    return null;
  }
  if (user && !USER_RE.test(user)) return null;
  // The `ssh ` prefix keeps a bare host from reading as a search, a serial port or a local shell.
  return `ssh ${user ? `${user}@` : ""}${host}${parsed.port ? `:${parsed.port}` : ""}`;
}

/** Fills the quick-connect prompt from an `ssh://` link, once the app is unlocked; never connects. */
export function startSshLinks(): () => void {
  let pending: string | null = null;
  let unsubscribeLock: (() => void) | null = null;
  const flush = () => {
    if (pending === null || useAppLockStore.getState().kind !== null) return;
    const text = pending;
    pending = null;
    unsubscribeLock?.();
    unsubscribeLock = null;
    useUIStore.getState().openOmniWith(text);
  };
  const open = (url: string | null | undefined) => {
    const text = url ? sshUrlToQuickConnect(url) : null;
    if (!text) return;
    pending = text;
    unsubscribeLock ??= useAppLockStore.subscribe(flush);
    flush();
  };
  let unlisten: (() => void) | null = null;
  let stopped = false;
  void invoke<string | null>("ssh_link_take").then(open).catch(() => {});
  void listen<string>("ssh-link", (e) => open(e.payload))
    .then((fn) => {
      if (stopped) fn();
      else unlisten = fn;
    })
    .catch(() => {});
  return () => {
    stopped = true;
    unlisten?.();
    unsubscribeLock?.();
  };
}

/** `unsupported`: why this install can't take the links ("store" for MSIX, "platform" for macOS). */
export interface SshHandlerState { registered: boolean; overridden: boolean; unsupported: "store" | "platform" | null }

export const sshHandlerState = (): Promise<SshHandlerState> => invoke<SshHandlerState>("ssh_link_handler_get");
export const setSshHandler = (on: boolean): Promise<void> => invoke<void>("ssh_link_handler_set", { on });

export async function createHostShortcut(conn: Pick<Connection, "id" | "name" | "host">): Promise<void> {
  const name = conn.name?.trim() || conn.host;
  try {
    const path = await invoke<string>("host_shortcut_create", { hostId: conn.id, name });
    appToast("success", i18n.t("hosts.shortcut.created", { path }));
  } catch (e) {
    appToast("error", i18n.t("hosts.shortcut.failed", { error: e instanceof Error ? e.message : String(e) }));
  }
}

/** A link without a proof stays silent, as desktop always ignored `voltius://connect`. */
export async function openHostFromLink(hostId: string, proof: string | undefined): Promise<void> {
  if (!proof) return;
  const genuine = await invoke<boolean>("host_link_verify", { hostId, proof }).catch(() => false);
  if (!genuine) {
    appToast("error", i18n.t("hosts.shortcut.refused"));
    return;
  }
  requestHostConnect(hostId);
}

export function useDesktopHostLinks(): void {
  usePendingHostOpen(launchHost, () => appToast("error", i18n.t("hosts.shortcut.missing")));
}
