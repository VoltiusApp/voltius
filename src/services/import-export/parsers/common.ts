import { DESKTOP_DEFAULT_PORT, type DesktopProtocol, TELNET_DEFAULT_PORT } from "@/utils/connectionType";
import type { ConnectionExport, FolderExport } from "../formats";

export interface SerialSettings {
  port: string;
  baud: number;
  dataBits: number;
  parity: "none" | "odd" | "even";
  stopBits: number;
  rtsCts: boolean;
  xonXoff: boolean;
}

export function serialConnection(name: string | undefined, notes: string | undefined, s?: SerialSettings): ConnectionExport {
  return {
    name,
    tags: [],
    connection_type: "serial",
    ...(s && {
      serial_port: s.port,
      serial_baud: s.baud,
      serial_data_bits: s.dataBits,
      serial_parity: s.parity,
      serial_stop_bits: s.stopBits,
      serial_flow_control: s.rtsCts ? "rts-cts" : s.xonXoff ? "xon-xoff" : "none",
    }),
    ...(notes && { notes }),
  };
}

interface TelnetSource {
  name?: string;
  host: string;
  port?: number;
  username?: string;
  notes?: string;
}

export function telnetConnection(s: TelnetSource): ConnectionExport {
  return {
    name: s.name,
    host: s.host,
    port: s.port || TELNET_DEFAULT_PORT,
    username: s.username ?? "",
    auth_type: "password",
    tags: [],
    connection_type: "telnet",
    ...(s.notes && { notes: s.notes }),
  };
}

export function splitHostPort(address: string): { host: string; port?: number } {
  const v6 = address.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (v6) return { host: v6[1], port: v6[2] ? Number(v6[2]) : undefined };
  const m = address.match(/^([^:]+):(\d+)$/);
  return m ? { host: m[1], port: Number(m[2]) } : { host: address };
}

interface DesktopSource {
  name?: string;
  host: string;
  port?: number;
  username?: string;
  domain?: string;
  password?: string;
  gateway?: string;
}

function splitDomainUser(user: string): { username: string; domain?: string } {
  const i = user.indexOf("\\");
  return i > 0 ? { domain: user.slice(0, i), username: user.slice(i + 1) } : { username: user };
}

export function desktopConnection(type: DesktopProtocol, s: DesktopSource): ConnectionExport {
  const user = type === "rdp" ? splitDomainUser(s.username ?? "") : { username: s.username ?? "" };
  const domain = s.domain || user.domain;
  return {
    name: s.name,
    host: s.host,
    port: s.port || DESKTOP_DEFAULT_PORT[type],
    username: user.username,
    tags: [],
    connection_type: type,
    ...(type === "rdp" && domain && { rdp: { domain } }),
    ...(type === "rdp" && s.gateway && { rdp_gateway: { host: s.gateway } }),
    ...(s.password && { password: s.password }),
  };
}

export function folderTree(eidPrefix: string) {
  const folders: FolderExport[] = [];
  const eidByPath = new Map<string, string>();
  const folderEid = (path: string[]): string | undefined => {
    if (!path.length) return undefined;
    const key = path.join("/");
    let eid = eidByPath.get(key);
    if (!eid) {
      const parent = folderEid(path.slice(0, -1));
      eid = `${eidPrefix}${folders.length}`;
      eidByPath.set(key, eid);
      folders.push({ _eid: eid, name: path[path.length - 1], object_type: "connection", ...(parent && { parent_folder_eid: parent }) });
    }
    return eid;
  };
  return { folders, folderEid };
}

export function pruneUnusedFolders(folders: FolderExport[], connections: ConnectionExport[]): FolderExport[] {
  const parentOf = new Map(folders.map((f) => [f._eid, f.parent_folder_eid]));
  const keep = new Set<string>();
  for (const c of connections) {
    for (let eid = c._folder_eid; eid && !keep.has(eid); eid = parentOf.get(eid)) keep.add(eid);
  }
  return folders.filter((f) => keep.has(f._eid));
}

export const looksLikePrivateKey = (text: string) =>
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text) || text.trimStart().startsWith("PuTTY-User-Key-File");
