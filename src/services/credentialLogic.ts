import type { Connection, Identity, SshAgentLogin } from "@/types";

export interface ResolvedCredentials {
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  identityId?: string;
  keyId?: string;
}

type FindIdentity = (id: string) => Promise<Pick<Identity, "username" | "key_id"> | undefined>;
type FetchSecret = (key: string) => Promise<string | null>;
/** Whether a pasted or dropped public-key text is an OpenSSH certificate. */
export const isCertificateText = (text: string): boolean => /^\S+-cert-v01@openssh\.com\s+\S+/.test(text.trim());

/** Unix seconds; null bounds are open. `matches_key` is null without a public key to compare. */
export interface CertificateInfo {
  key_id: string;
  principals: string[];
  valid_after: number | null;
  valid_before: number | null;
  matches_key: boolean | null;
}

export type CertificateStatus =
  | { tone: "error"; key: "otherKey" | "unreadable" }
  | { tone: "error" | "dim"; key: "expired" | "notYetValid" | "validUntil"; at: number; principals: string[] }
  | { tone: "dim"; key: "validForever"; principals: string[] };

export function certificateStatus(info: CertificateInfo | null, nowSecs: number): CertificateStatus {
  if (!info) return { tone: "error", key: "unreadable" };
  if (info.matches_key === false) return { tone: "error", key: "otherKey" };
  const { principals } = info;
  if (info.valid_before !== null && nowSecs >= info.valid_before) return { tone: "error", key: "expired", at: info.valid_before, principals };
  if (info.valid_after !== null && nowSecs < info.valid_after) return { tone: "dim", key: "notYetValid", at: info.valid_after, principals };
  if (info.valid_before !== null) return { tone: "dim", key: "validUntil", at: info.valid_before, principals };
  return { tone: "dim", key: "validForever", principals };
}

/** A keychain key's OpenSSH certificate, if it has one. */
export type CertificateOf = (keyId: string) => string | undefined;

/** The key's private key, with its certificate appended; the backend tries the certificate first. */
export async function keyMaterial(keyId: string, fetchSecret: FetchSecret, certificateOf?: CertificateOf): Promise<string | undefined> {
  const privateKey = (await fetchSecret(`key:${keyId}:private`)) ?? undefined;
  const certificate = privateKey ? certificateOf?.(keyId)?.trim() : undefined;
  return certificate ? `${privateKey!.trimEnd()}\n${certificate}\n` : privateKey;
}

const AGENT_MATERIAL = "voltius-ssh-agent";

/** Stands where a private key would: the backend asks the SSH agent to sign instead.
 *  Read by `Choice::parse` in src-tauri/src/ssh/agent.rs. */
export const agentKeyMaterial = (agent: SshAgentLogin): string =>
  [AGENT_MATERIAL, ...(agent.key ? [agent.key] : [])].join("\n");

/** The key `material` asks the agent for, null for any; undefined when it is no agent material. */
export function agentKeyOf(material: string | undefined): string | null | undefined {
  const [marker, key] = material?.split("\n") ?? [];
  return marker === AGENT_MATERIAL ? key ?? null : undefined;
}

interface ConnKey {
  id: string;
  username: string;
  key_id?: string;
  identity_id?: string;
  ssh_agent?: SshAgentLogin;
  connection_type?: Connection["connection_type"];
}

export async function identityCredentials(
  identity: Pick<Identity, "id" | "username" | "key_id">,
  fetchSecret: FetchSecret,
  certificateOf?: CertificateOf,
): Promise<ResolvedCredentials> {
  const password = (await fetchSecret(`identity:${identity.id}:password`)) ?? undefined;
  const privateKey = identity.key_id ? await keyMaterial(identity.key_id, fetchSecret, certificateOf) : undefined;
  const passphrase = identity.key_id ? (await fetchSecret(`key:${identity.key_id}:passphrase`)) ?? undefined : undefined;
  return { username: identity.username, password, privateKey, passphrase, identityId: identity.id, keyId: identity.key_id };
}

export async function resolveCredentials(
  conn: ConnKey,
  findIdentity: FindIdentity,
  fetchSecret: FetchSecret,
  certificateOf?: CertificateOf,
): Promise<ResolvedCredentials> {
  if (conn.identity_id) {
    const identity = await findIdentity(conn.identity_id);
    if (identity) return identityCredentials({ ...identity, id: conn.identity_id }, fetchSecret, certificateOf);
  }

  const password = (await fetchSecret(`password:${conn.id}`)) ?? undefined;
  // A database host's key:<id> is its TLS client key, never an SSH key.
  if (conn.connection_type === "database") return { username: conn.username, password };
  // A key set later by a version without the agent, or by the SSH config, wins.
  if (conn.ssh_agent && !conn.key_id) return { username: conn.username, password, privateKey: agentKeyMaterial(conn.ssh_agent) };
  const privateKey = conn.key_id
    ? await keyMaterial(conn.key_id, fetchSecret, certificateOf)
    : (await fetchSecret(`key:${conn.id}`)) ?? undefined;
  const passphrase = conn.key_id
    ? (await fetchSecret(`key:${conn.key_id}:passphrase`)) ?? undefined
    : (await fetchSecret(`passphrase:${conn.id}`)) ?? undefined;
  return { username: conn.username, password, privateKey, passphrase, keyId: conn.key_id };
}
