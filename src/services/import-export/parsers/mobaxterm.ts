import { invoke } from "@/lib/invoke";
import { importedBundle } from "../formats";
import type { ConnectionExport, ExportBundle, IdentityExport } from "../formats";
import { desktopConnection } from "./common";

// Session lines are Name=#ICON#TYPE%host%port%username%auth...; #ICON# is the icon, not the type.
const SESSION_TYPE = { ssh: "0", rdp: "4", vnc: "5" } as const;

function toConnection(name: string, fields: string[], tags: string[]): ConnectionExport | undefined {
  const host = fields[1]?.trim();
  if (!host) return undefined;
  const port = parseInt(fields[2] ?? "", 10) || undefined;
  const username = fields[3]?.trim() ?? "";
  switch (fields[0]?.trim()) {
    case SESSION_TYPE.ssh:
      return {
        name,
        host,
        port: port ?? 22,
        username,
        auth_type: fields[4]?.trim() === "3" ? "key" : "password",
        tags,
      };
    case SESSION_TYPE.rdp:
      return { ...desktopConnection("rdp", { name, host, port, username }), tags };
    case SESSION_TYPE.vnc:
      return { ...desktopConnection("vnc", { name, host, port }), tags };
    default:
      return undefined;
  }
}

export function connectionsFromMobaXterm(text: string): ConnectionExport[] {
  const connections: ConnectionExport[] = [];
  let currentFolder: string | undefined;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();

    if (line.startsWith("[") && line.endsWith("]")) {
      currentFolder = undefined;
      continue;
    }

    if (line.startsWith("SubRep=")) {
      const folder = line.slice(7).trim().replace(/\\/g, "/");
      currentFolder = folder || undefined;
      continue;
    }

    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;

    const name = line.slice(0, eqIdx).trim();
    const value = line.slice(eqIdx + 1).trim();

    const icon = value.match(/^#\d+#/);
    if (!icon) continue;

    const connection = toConnection(name, value.slice(icon[0].length).split("%"), currentFolder ? [currentFolder] : []);
    if (connection) connections.push(connection);
  }

  return connections;
}

// ─── Live extraction (Windows, MobaXterm ≥25/v26) ───────────────────────────────
// The `mobaxterm_extract` Tauri command reads HKCU\Software\Mobatek\MobaXterm,
// derives the AES key via DPAPI (no master password needed), decrypts the P
// (session passwords) and C (saved credentials) subkeys, and reconstructs the
// bookmark sections into INI text. Session structure is parsed here (one source
// of truth) and enriched with the decrypted passwords.

interface MobaCredential {
  name: string;
  username: string;
  password: string;
}

interface MobaSnapshot {
  /** Bookmark sections as INI text (reconstructed from the registry, or the
   *  MobaXterm.ini file for the Portable edition). Null if neither was found. */
  ini: string | null;
  /** P subkey: decrypted session passwords keyed by their registry value name
   *  (MobaXterm uses `username@host`). */
  passwords: Record<string, string>;
  /** C subkey: decrypted saved credentials. */
  credentials: MobaCredential[];
  /** False when DPAPI key derivation failed — sessions still import, passwordless. */
  key_derived: boolean;
}

export async function extractMobaXtermBundle(): Promise<ExportBundle> {
  const snap = await invoke<MobaSnapshot>("mobaxterm_extract");

  const connections = snap.ini ? connectionsFromMobaXterm(snap.ini) : [];
  // MobaXterm keys P-subkey entries by `username@host`; an RDP user may be saved as `DOMAIN\user`.
  for (const c of connections) {
    if (c.auth_type === "key" || c.connection_type === "vnc") continue;
    const savedUser = c.rdp?.domain ? `${c.rdp.domain}\\${c.username}` : c.username;
    const pw = snap.passwords[`${c.username}@${c.host}`] || snap.passwords[`${savedUser}@${c.host}`];
    if (pw) c.password = pw;
  }

  const identities: IdentityExport[] = snap.credentials.map((cr) => ({
    name: cr.name,
    username: cr.username,
    password: cr.password,
  }));

  return importedBundle({ connections, identities });
}
