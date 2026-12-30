// Pure types, JSON serialization, encryption, and format detection.
// Format-specific parsers live in parsers/*.ts — one file per format.

import type { ConnectionFormData, SnippetDatabaseScope, SnippetTargetTag } from "@/types";
import type { ConnectionSecrets } from "./secretsLogic";
import { CONNECTION_SECRET_FIELDS } from "@/services/teamVaultSecretKeys";
import type { SnippetStepExport } from "./snippetRefs";
import i18n from "@/i18n";
import { decryptXChaCha20Poly1305, encryptXChaCha20Poly1305 } from "../crypto/xchacha.ts";
import { base64ToBytes, bytesToBase64 } from "@/utils/base64";
import { isPuttyExport } from "./parsers/putty";
import { isOpensshConfig } from "./parsers/openssh";
import { isRdpFile } from "./parsers/rdpfile";
import { isRemminaProfile } from "./parsers/remmina";
import { compareVersions } from "@/plugins/version";

// ─── Shared types ─────────────────────────────────────────────────────────────
// _eid fields are export-scoped IDs used only within a bundle for cross-referencing.
// They are never stored in the vault and are stripped on import after resolution.

export interface FolderExport {
  _eid: string;
  name: string;
  object_type: string;
  parent_folder_eid?: string;
  color?: string;
  icon?: string;
}

export interface KeyExport {
  _eid?: string;
  name?: string;
  key_type?: string;
  /** The key's OpenSSH certificate; public, like key_type. */
  certificate?: string;
  tags?: string[];
  private_key?: string;
  public_key?: string;
  passphrase?: string;
  _folder_eid?: string;
}

// Stand-ins for credentials left out of an export: import links them to the vault's own copy, never creates them.
export interface KeyRefExport {
  _eid: string;
  name?: string;
  public_key: string;
}

export interface IdentityRefExport {
  _eid: string;
  name: string;
  username: string;
}

export interface IdentityExport {
  _eid?: string;
  name?: string;
  username: string;
  password?: string;
  totp?: string;
  tags?: string[];
  _key_eid?: string;    // → KeyExport._eid in the same bundle
  _folder_eid?: string;
}

export interface JumpHostExport {
  id: string;
  host: string;
  port: number;
  username: string;
  identity_id?: string;     // raw source-vault id; no released build writes it, the import reports it as a lost link
  _identity_eid?: string;   // → IdentityExport._eid in the same bundle
  _connection_eid?: string; // → ConnectionExport._eid in the same bundle
}

// Local ids are replaced by _eid cross-refs; everything else passes through.
type ConnectionPassthrough = Omit<ConnectionFormData,
  "identity_id" | "key_id" | "folder_id" | "vault_id" | "jump_hosts" | "pre_snippet_id" | "post_snippet_id" | "rdp_gateway">;

export interface RdpGatewayExport {
  host: string;
  _identity_eid?: string; // → IdentityExport._eid in the same bundle
}

export interface ConnectionExport extends ConnectionPassthrough, ConnectionSecrets {
  _eid?: string;        // → referenced by PortForwardingRuleExport._connection_eids
  _key_eid?: string;      // → KeyExport._eid in the same bundle
  _identity_eid?: string; // → IdentityExport._eid in the same bundle
  _folder_eid?: string;
  _pre_snippet_eid?: string;  // → SnippetExport._eid in the same bundle
  _post_snippet_eid?: string;
  /** Set by a parser, never read from a file: finds the host it was imported to by protocol, address and port. */
  _match_address?: boolean;
  jump_hosts?: JumpHostExport[];
  rdp_gateway?: RdpGatewayExport;
}

// Raw source-vault ids pre-v0.43.0 builds wrote on connections; never written today.
export interface LegacyConnectionIds {
  key_id?: string;
  pre_snippet_id?: string;
  post_snippet_id?: string;
}

export function secretBearingTypes(bundle: ExportBundle): string[] {
  const out: string[] = [];
  if (bundle.connections.some((c) => CONNECTION_SECRET_FIELDS.some((f) => c[f]) || c.notes)) out.push("connections");
  if (bundle.identities.some((i) => i.password || i.totp)) out.push("identities");
  if (bundle.keys.some((k) => k.private_key || k.passphrase)) out.push("keys");
  return out;
}

export interface SnippetTargetsExport {
  _connection_eids: string[]; // → ConnectionExport._eid, or the raw id of a host left out of the bundle
  tags: SnippetTargetTag[]; // vault_id is raw; an unknown one matches no host
  background?: boolean;
}

export interface SnippetExport {
  _eid?: string;
  name: string;
  steps?: SnippetStepExport[];
  /** @deprecated legacy single-script bundles; normalized to `steps` on import. */
  content?: string;
  description?: string;
  database?: SnippetDatabaseScope;
  targets?: SnippetTargetsExport;
  tags: string[];
  favorite: boolean;
  only_for_connection_tags: string[];
  only_for_distros: string[];
  _folder_eid?: string;
}

export interface PortForwardingRuleExport {
  _eid?: string;
  name: string;
  local_port: number;
  remote_port: number;
  remote_host: string;
  tunnel_type?: string;
  bind_host?: string;
  target_host?: string;
  description?: string;
  _connection_eids: string[]; // → ConnectionExport._eid in the same bundle
  _folder_eid?: string;
}

export interface ImportNotice {
  kind: "pattern" | "match" | "include" | "includeOutside" | "key" | "proxyCommand" | "unreadable" | "logonActions" | "logonActionsHosts" | "logonActionsKept" | "logonActionsTeam";
  text: string;
}

export const EXPORT_SCHEMA_VERSION = 1;

export interface ExportBundle {
  version: typeof EXPORT_SCHEMA_VERSION;
  /** Set only by a change older readers would misread: builds below it refuse the file. */
  min_reader_version?: number;
  /** Set on import when the file has a newer schema: what that schema added may be missing. */
  newer_schema?: number;
  exported_at: string;
  /** The Voltius version that wrote the file; absent in files from before it was recorded. */
  app_version?: string;
  folders: FolderExport[];
  connections: ConnectionExport[];
  identities: IdentityExport[];
  keys: KeyExport[];
  snippets: SnippetExport[];
  portForwardingRules: PortForwardingRuleExport[];
  keyRefs?: KeyRefExport[];
  identityRefs?: IdentityRefExport[];
  notices?: ImportNotice[];
}

export interface LockedImport {
  kind: "backup" | "securecrt";
  unlock(passphrase: string): Promise<ExportBundle>;
  withoutSecrets?(): ExportBundle;
}

export type ImportOutcome = ExportBundle | LockedImport;

export const isLocked = (o: ImportOutcome): o is LockedImport => "unlock" in o;

// A newer build may add fields without raising the schema version, so its app_version counts too.
export function madeByNewerVoltius(bundle: ExportBundle, running: string | null): boolean {
  return !!bundle.newer_schema || (!!bundle.app_version && !!running && compareVersions(bundle.app_version, running) > 0);
}

export function importedBundle(parts: Partial<Omit<ExportBundle, "version" | "exported_at">>): ExportBundle {
  return { version: EXPORT_SCHEMA_VERSION, exported_at: "", folders: [], connections: [], identities: [], keys: [], snippets: [], portForwardingRules: [], ...parts };
}

// ─── JSON ─────────────────────────────────────────────────────────────────────

export function toJSON(bundle: ExportBundle): string {
  return JSON.stringify(bundle, null, 2);
}

const BUNDLE_COLLECTIONS = ["folders", "connections", "identities", "keys", "snippets", "portForwardingRules", "keyRefs", "identityRefs"] as const;

export function fromJSON(text: string): ExportBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(i18n.t("common.error.invalidJson"));
  }
  const b = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  const version = b?.version;
  if (!b || typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new Error(i18n.t("common.error.notVoltiusExportBundle"));
  }
  if (typeof b.min_reader_version === "number" && b.min_reader_version > EXPORT_SCHEMA_VERSION) {
    throw new Error(i18n.t("common.error.exportBundleTooNew"));
  }
  // A collection may be missing, but one that is there and is not a list means
  // the file is damaged; reading it as empty would drop its records unnoticed.
  const list = <T,>(key: (typeof BUNDLE_COLLECTIONS)[number]): T[] => {
    const value = b[key];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.some((v) => typeof v !== "object" || v === null)) {
      throw new Error(i18n.t("common.error.malformedExportBundle", { collection: key }));
    }
    return value as T[];
  };
  return {
    version: EXPORT_SCHEMA_VERSION,
    ...(version > EXPORT_SCHEMA_VERSION ? { newer_schema: version } : {}),
    exported_at: typeof b.exported_at === "string" ? b.exported_at : new Date().toISOString(),
    ...(typeof b.app_version === "string" ? { app_version: b.app_version } : {}),
    folders: list("folders"),
    connections: list<ConnectionExport>("connections").map(({ _match_address: _, ...c }) => c),
    identities: list("identities"),
    keys: list("keys"),
    snippets: list("snippets"),
    portForwardingRules: list("portForwardingRules"),
    keyRefs: list("keyRefs"),
    identityRefs: list("identityRefs"),
  };
}

// ─── Encrypted bundle (XChaCha20-Poly1305, PBKDF2 key derivation) ─────────────

interface EncryptedBundleFile {
  type: "voltius-encrypted";
  version: 2;
  cipher: "xchacha20poly1305";
  salt: string; // base64, 16 bytes
  nonce: string; // base64, 24 bytes
  data: string; // base64 ciphertext
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    raw,
    256,
  );
  return new Uint8Array(bits);
}

export async function encryptText(plaintext: string, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16)) as Uint8Array<ArrayBuffer>;
  const key = await deriveKey(password, salt);
  const encrypted = encryptXChaCha20Poly1305(key, new TextEncoder().encode(plaintext));
  const file: EncryptedBundleFile = {
    type: "voltius-encrypted",
    version: 2,
    cipher: "xchacha20poly1305",
    salt: bytesToBase64(salt),
    nonce: bytesToBase64(encrypted.nonce),
    data: bytesToBase64(encrypted.ciphertext),
  };
  return JSON.stringify(file, null, 2);
}

export async function decryptText(text: string, password: string): Promise<string> {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error(i18n.t("common.error.invalidEncryptedFile")); }
  const obj = parsed as EncryptedBundleFile;
  if (obj?.type !== "voltius-encrypted") throw new Error(i18n.t("common.error.notEncryptedVoltiusBackup"));
  if (obj.version !== 2 || obj.cipher !== "xchacha20poly1305") throw new Error(i18n.t("common.error.unsupportedEncryptedBackup"));
  const key = await deriveKey(password, base64ToBytes(obj.salt));
  let decrypted: Uint8Array;
  try {
    decrypted = decryptXChaCha20Poly1305(key, base64ToBytes(obj.nonce), base64ToBytes(obj.data));
  } catch {
    throw new Error(i18n.t("common.error.wrongPasswordOrCorrupted"));
  }
  return new TextDecoder().decode(decrypted);
}

// ─── Format detection ──────────────────────────────────────────────────────────

// The top-level `type` of a JSON object, wherever it sits in the file.
function jsonType(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as { type?: unknown }).type : undefined;
  } catch {
    return undefined;
  }
}

export const isSecureCrtXml = (text: string) => /^(<\?xml[^>]*>\s*)?<VanDyke\b/.test(text);

export const isFileZillaXml = (text: string) => /^(<\?xml[^>]*>\s*)?<FileZilla3\b/.test(text);

export function detectFormat(text: string): "json" | "csv" | "mobaxterm" | "termius" | "zoc" | "putty" | "securecrt" | "openssh" | "rdpfile" | "remmina" | "filezilla" | "voltius-encrypted" | null {
  const t = text.trim();
  if (/^ZOC[\d.]+ \/\/ HOST DIRECTORY/.test(t)) return "zoc";
  if (isPuttyExport(t)) return "putty";
  if (isSecureCrtXml(t) || /^[SDZB]:"[^"]+"=/.test(t)) return "securecrt";
  if (isFileZillaXml(t)) return "filezilla";
  if (isRemminaProfile(t)) return "remmina";
  if (isRdpFile(t)) return "rdpfile";
  if (t.startsWith("{")) {
    if (jsonType(t) === "voltius-encrypted") return "voltius-encrypted";
    if (/"records"\s*:/.test(t.slice(0, 300)) && /"version"\s*:\s*[12]/.test(t.slice(0, 300))) return "termius";
    return "json";
  }
  if (t.startsWith("[") && /#\d+#/.test(t)) return "mobaxterm";
  // Termius dumps are JSON arrays of strings; each string is an escaped JSON object
  // containing Termius-specific field names like `connection_type` / `user_name`.
  if (t.startsWith("[") && /\\"(?:connection_type|user_name)\\"/.test(t)) return "termius";
  if (t.startsWith("[")) return "json";
  if (isOpensshConfig(t)) return "openssh";
  const firstLine = t.split("\n")[0].toLowerCase();
  if (firstLine.includes("host") || firstLine.includes("username") || firstLine.includes("user")) return "csv";
  return null;
}
