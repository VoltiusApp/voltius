import { sftpOpen, sftpConnect, ftpConnect, webdavConnect } from "@/services/sftp";
import { reportWakeStep, wakeBeforeConnect } from "@/services/wakeOnLan";
import { withConnectPrompts } from "@/services/authPrompt";
import { connectionJumpHost, resolveConnectionCredentials, resolveJumpHosts } from "@/services/credentials";
import { firstHopProxy, resolveFirstHop } from "@/services/proxy";
import { resolveKeepalive } from "@/utils/keepalive";
import { resolveHostAuthTimeout, resolveHostKeepalive } from "@/stores/connectivitySettingsStore";
import { genId } from "@/components/filetransfer/SFTPTypes";
import type { Connection, TerminalSession } from "@/types";
import type { DynamicContext } from "@/services/snippetParser";

export type RunTarget =
  | {
      kind: "session";
      sessionId: string;
      sessionType: TerminalSession["type"];
      connectionId?: string;
      /** Pre-captured `{{connection.*}}` values, for callers whose session row may
       *  be gone by the time the sequence resolves them (e.g. post-commands). */
      context?: Omit<DynamicContext, "clipboard">;
      /** Pre-captured display label, for the same reason. */
      label?: string;
    }
  | { kind: "connection"; connection: Connection };

export async function resolveSftpIdForTarget(target: RunTarget): Promise<string> {
  if (target.kind === "session") {
    return sftpOpen(target.sessionId);
  }
  return connectFileBackend(target.connection, genId());
}

/** `interactive`: only a caller that renders the connection overlay for `connectId`.
 *  `relink`: a lost SFTP session to reconnect into (SFTP only).
 *  `background`: a retry nobody started; the overlay still shows host-key conflicts, never sign-in questions. */
export async function connectFileBackend(
  conn: Connection,
  connectId: string,
  interactive = false,
  relink?: string,
  background = false,
): Promise<string> {
  if (conn.connection_type === "ftp") {
    const creds = await resolveConnectionCredentials(conn);
    return ftpConnect({ host: conn.host, port: conn.port, username: creds.username, password: creds.password, secure: !!conn.ftp_secure });
  }
  if (conn.connection_type === "webdav") {
    const [creds, proxy] = await Promise.all([resolveConnectionCredentials(conn), firstHopProxy(conn)]);
    return webdavConnect({ connectId, url: conn.webdav_url ?? "", username: creds.username, password: creds.password, proxy, interactive });
  }
  return sftpConnectToConnection(conn, connectId, relink, interactive && !background);
}

/** `stepEvent`: where the wake-on-LAN wait is reported (the connection overlay's step event). */
export async function prepareSshDial(conn: Connection, stepEvent: string) {
  await wakeBeforeConnect(conn, { onWaiting: reportWakeStep(stepEvent, conn.host) });
  return Promise.all([resolveConnectionCredentials(conn), resolveJumpHosts(conn), resolveFirstHop(conn)]);
}

/** Dials `conn` as the last hop of its own chain, for a connection of its own without a terminal. */
export async function dialAsLastHop(conn: Connection, stepEvent: string) {
  const [creds, jumpHosts, { proxy, knock }] = await prepareSshDial(conn, stepEvent);
  return {
    jumpHosts: [...jumpHosts, connectionJumpHost(conn, creds)],
    proxy: proxy ?? null,
    knock: knock ?? null,
    legacyAlgorithms: conn.legacy_algorithms ?? false,
  };
}

/** `interactive`: the caller shows the server's sign-in questions for `connectId` (see ConnectionOverlay). */
export async function sftpConnectToConnection(
  conn: Connection,
  connectId: string,
  relink?: string,
  interactive = false,
): Promise<string> {
  const [creds, jumpHosts, route] = await prepareSshDial(conn, `sftp-step-${connectId}`);
  const ka = resolveKeepalive(resolveHostKeepalive(conn.keepalive_preset));
  const connect = () => sftpConnect({
    connectId,
    host: conn.host,
    port: conn.port,
    username: creds.username,
    password: creds.password,
    privateKey: creds.privateKey,
    passphrase: creds.passphrase,
    jumpHosts: jumpHosts.length > 0 ? jumpHosts : undefined,
    keepaliveIntervalSecs: ka.intervalSecs,
    keepaliveMax: ka.max,
    relink,
    legacyAlgorithms: conn.legacy_algorithms,
    authTimeoutSecs: resolveHostAuthTimeout(conn.auth_timeout_secs),
    // The backend always passes questions on; only a connect the user started may show them.
    interactive: true,
    ...route,
  });
  return withConnectPrompts("sftp-auth-prompt", connectId, conn, interactive, connect);
}
