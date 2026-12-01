import { invoke } from "@/lib/invoke";
import { listen } from "@tauri-apps/api/event";
import i18n from "@/i18n";
import { useUIStore } from "@/stores/uiStore";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import type { Connection } from "@/types";

const USER_RE = /^[A-Za-z0-9._-]{1,64}$/;
const HOST_RE = /^(?:\[[0-9a-f:.]+\]|[A-Za-z0-9.-]{1,253})$/i;

/**
 * `ssh://[user@]host[:port]` as the quick-connect text `user@host:port`, or null.
 * A password in the link is dropped (a link is never where a password comes from),
 * and so are the `;fingerprint=…` parameters of the URI draft.
 */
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
  if (user && (!USER_RE.test(user) || user.startsWith("-"))) return null;
  return `${user ? `${user}@` : ""}${host}${parsed.port ? `:${parsed.port}` : ""}`;
}

/**
 * Opens `ssh://` links the OS hands to the app (at launch, or to the running app)
 * in the quick-connect prompt, filled in. The user still presses Connect: a link
 * from a web page never connects by itself.
 */
export function startSshLinks(): () => void {
  const open = (url: string | null | undefined) => {
    const text = url ? sshUrlToQuickConnect(url) : null;
    if (text) useUIStore.getState().openOmniWith(text);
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
  };
}

/** Whether this desktop can make Voltius its `ssh://` handler from the app (Windows, Linux). */
export const sshHandlerSwitchable = (platform: string | null): boolean => platform === "windows" || platform === "linux";

export const sshHandlerRegistered = (): Promise<boolean> => invoke<boolean>("ssh_link_handler_get");
export const setSshHandler = (on: boolean): Promise<void> => invoke<void>("ssh_link_handler_set", { on });

function toast(message: string, severity: "success" | "error") {
  useNotificationStore.getState().addToast({ source: APP_SOURCE, type: "toast", message, severity, duration: severity === "error" ? 5000 : 3500 });
}

/** Puts a shortcut on the desktop that opens `conn`; only its id and name go into it. */
export async function createHostShortcut(conn: Pick<Connection, "id" | "name" | "host">): Promise<void> {
  const name = conn.name?.trim() || conn.host;
  try {
    const path = await invoke<string>("host_shortcut_create", { hostId: conn.id, name });
    toast(i18n.t("hosts.shortcut.created", { path }), "success");
  } catch (e) {
    toast(i18n.t("hosts.shortcut.failed", { error: e instanceof Error ? e.message : String(e) }), "error");
  }
}

/**
 * A desktop shortcut's `voltius://connect` link: opens a session to that host,
 * as clicking it in Hosts does. The link names an id this device already has and
 * carries no credential, so a forged one can only open the user's own host.
 */
export async function openHostFromLink(hostId: string): Promise<void> {
  const [{ useConnectionStore }, { useSessionStore }] = await Promise.all([
    import("@/stores/connectionStore"),
    import("@/stores/sessionStore"),
  ]);
  const { connections, teamConnections } = useConnectionStore.getState();
  const known = [...connections, ...Object.values(teamConnections ?? {}).flat()].some((c) => c.id === hostId);
  if (!known) {
    toast(i18n.t("hosts.shortcut.missing"), "error");
    return;
  }
  useUIStore.getState().setActiveNav("terminal");
  await useSessionStore.getState().connect(hostId).catch((e) =>
    toast(e instanceof Error ? e.message : String(e), "error"),
  );
}
