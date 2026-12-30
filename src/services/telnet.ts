import { invoke } from "@/lib/invoke";
import { withConnectPrompts } from "@/services/authPrompt";
import { loginScriptsOf } from "@/services/loginScripts";
import { prepareSshDial } from "@/services/sftpTarget";
import type { Connection } from "@/types";

/** Until the terminal is fitted, a telnet server learns this size; the fit sends the real one. */
const INITIAL_SIZE = { cols: 80, rows: 24 } as const;

/**
 * Opens a telnet session: wakes the host, signs in to any jump hosts on the way,
 * then hands the stream to the backend. A saved user name and password answer the
 * server's login and password prompts once each, unless the host has automatic answers:
 * those take over the whole login, and both answering one prompt would send it twice.
 *
 * Output goes through the same gated stream as a local shell's (`onLocalOutput`,
 * `onLocalClosed`, `localReady`): the banner and login prompt arrive before the terminal
 * has subscribed, and the backend holds them until it has.
 */
export async function telnetConnect(conn: Connection, sessionId: string): Promise<void> {
  const [creds, jumpHosts, { proxy, knock }] = await prepareSshDial(conn, `ssh-step-${sessionId}`);
  const signsIn = loginScriptsOf(conn).length === 0;
  await withConnectPrompts("ssh-auth-prompt", sessionId, conn, true, () => invoke("telnet_connect", {
    sessionId,
    options: {
      host: conn.host,
      port: conn.port,
      username: (signsIn && creds.username) || undefined,
      password: (signsIn && creds.password) || undefined,
      localEcho: conn.telnet_local_echo,
      ...INITIAL_SIZE,
    },
    jumpHosts: jumpHosts.length ? jumpHosts : null,
    proxy: proxy ?? null,
    knock: knock ?? null,
  }));
}

export async function telnetWrite(sessionId: string, data: Uint8Array): Promise<void> {
  return invoke("telnet_write", { sessionId, data: Array.from(data) });
}

export async function telnetResize(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke("telnet_resize", { sessionId, cols, rows });
}

/** `reconnecting`: a new attempt follows at once, so a close racing the old one must not cancel it. */
export async function telnetDisconnect(sessionId: string, reconnecting = false): Promise<void> {
  return invoke("telnet_disconnect", { sessionId, reconnecting });
}
