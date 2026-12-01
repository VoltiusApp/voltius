import type { Identity } from "@/types";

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

/** A keychain key's OpenSSH certificate, if it has one. */
export type CertificateOf = (keyId: string) => string | undefined;

/**
 * A keychain key's private key, its certificate after it when it has one: the
 * backend signs in with the certificate first and falls back to the bare key.
 */
export async function keyMaterial(keyId: string, fetchSecret: FetchSecret, certificateOf?: CertificateOf): Promise<string | undefined> {
  const privateKey = (await fetchSecret(`key:${keyId}:private`)) ?? undefined;
  const certificate = privateKey ? certificateOf?.(keyId)?.trim() : undefined;
  return certificate ? `${privateKey!.trimEnd()}\n${certificate}\n` : privateKey;
}

interface ConnKey {
  id: string;
  username: string;
  key_id?: string;
  identity_id?: string;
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
  const privateKey = conn.key_id
    ? await keyMaterial(conn.key_id, fetchSecret, certificateOf)
    : (await fetchSecret(`key:${conn.id}`)) ?? undefined;
  const passphrase = conn.key_id
    ? (await fetchSecret(`key:${conn.key_id}:passphrase`)) ?? undefined
    : (await fetchSecret(`passphrase:${conn.id}`)) ?? undefined;
  return { username: conn.username, password, privateKey, passphrase, keyId: conn.key_id };
}
