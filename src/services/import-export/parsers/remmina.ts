import { invoke } from "@/lib/invoke";
import { DESKTOP_DEFAULT_PORT } from "@/utils/connectionType";
import { importedBundle } from "../formats";
import type { ConnectionExport, ExportBundle } from "../formats";
import { desktopConnection, folderTree, splitHostPort } from "./common";

type Profile = Map<string, string>;

interface RawProfile {
  text: string;
  password?: string | null;
}

const SSH_KEY_AUTH = new Set(["1", "3"]);

export const isRemminaProfile = (text: string) => /^\[remmina\]\r?$/m.test(text);

function profilesOf(text: string): Profile[] {
  const profiles: Profile[] = [];
  let current: Profile | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      current = line === "[remmina]" ? new Map() : undefined;
      if (current) profiles.push(current);
      continue;
    }
    const eq = line.indexOf("=");
    if (current && eq > 0) current.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return profiles;
}

function toConnection(p: Profile, password: string | undefined): ConnectionExport | undefined {
  const { host, port } = splitHostPort(p.get("server") ?? "");
  if (!host) return undefined;
  const name = p.get("name") || host;
  const username = p.get("username") || undefined;
  switch (p.get("protocol")) {
    case "RDP":
      return desktopConnection("rdp", { name, host, port, username, domain: p.get("domain"), password });
    case "VNC":
      // Remmina reads a VNC port below 100 as a display number.
      return desktopConnection("vnc", { name, host, port: port !== undefined && port < 100 ? DESKTOP_DEFAULT_PORT.vnc + port : port, username, password });
    case "SSH":
      return {
        name,
        host,
        port: port ?? 22,
        username: username ?? "",
        auth_type: SSH_KEY_AUTH.has(p.get("ssh_auth") ?? "") ? "key" : "password",
        tags: [],
        connection_type: "ssh",
        ...(password && { password }),
      };
    default:
      return undefined;
  }
}

export function bundleFromRemmina(raws: RawProfile[]): ExportBundle {
  const { folders, folderEid } = folderTree("rf");
  const connections = raws.flatMap(({ text, password }) => profilesOf(text).flatMap((p) => {
    const c = toConnection(p, password || undefined);
    if (!c) return [];
    const group = (p.get("group") ?? "").split("/").map((g) => g.trim()).filter(Boolean);
    return [{ ...c, _folder_eid: folderEid(group) }];
  }));
  return importedBundle({ folders, connections });
}

export async function extractRemminaBundle(dir?: string): Promise<ExportBundle> {
  return bundleFromRemmina(await invoke<RawProfile[]>("remmina_read_profiles", { dir: dir ?? null }));
}
