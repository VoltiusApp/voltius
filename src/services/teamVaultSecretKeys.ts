export type TeamSecretType =
  | "connection_password"
  | "connection_key"
  | "connection_passphrase"
  | "connection_proxy_password"
  | "connection_knock_sequence"
  | "connection_totp"
  | "connection_sudo_password"
  | "connection_login_secrets"
  | "identity_password"
  | "identity_totp"
  | "key_private"
  | "key_public"
  | "key_passphrase";

export const proxyPasswordKey = (connectionId: string) => `proxy_password:${connectionId}`;
export const knockSequenceKey = (connectionId: string) => `knock_sequence:${connectionId}`;
export const totpKey = (connectionId: string) => `totp:${connectionId}`;
export const sudoPasswordKey = (connectionId: string) => `sudo_password:${connectionId}`;
/** The secrets of a host's automatic answers, one value for all of them (see loginSecrets.ts). */
export const loginSecretsKey = (connectionId: string) => `login_secrets:${connectionId}`;
export const identityTotpKey = (identityId: string) => `identity:${identityId}:totp`;

/** Second factors, sudo passwords and the secrets of automatic answers stay in personal vaults: never uploaded to a team, whatever the server accepts. */
export const PERSONAL_ONLY_SECRET_TYPES: ReadonlySet<TeamSecretType> = new Set(["connection_totp", "identity_totp", "connection_sudo_password", "connection_login_secrets"]);

export const CONNECTION_SECRET_KEYS = {
  password: (id: string) => `password:${id}`,
  private_key: (id: string) => `key:${id}`,
  passphrase: (id: string) => `passphrase:${id}`,
  proxy_password: proxyPasswordKey,
  knock_sequence: knockSequenceKey,
  totp: totpKey,
  sudo_password: sudoPasswordKey,
  login_secrets: loginSecretsKey,
} as const;
export type ConnectionSecretField = keyof typeof CONNECTION_SECRET_KEYS;
export const CONNECTION_SECRET_FIELDS = Object.keys(CONNECTION_SECRET_KEYS) as ConnectionSecretField[];

export const GLOBAL_PROXY_SECRET_ID = "__global__";
export const GLOBAL_PROXY_PASSWORD_KEY = proxyPasswordKey(GLOBAL_PROXY_SECRET_ID);

export type SecretObjectKind = "connection" | "key" | "identity";
export const SECRET_OBJECT_KINDS: readonly SecretObjectKind[] = ["connection", "key", "identity"];

export const isSecretKind = (kind: string): kind is SecretObjectKind =>
  (SECRET_OBJECT_KINDS as readonly string[]).includes(kind);

const SECRET_KEYS: Record<SecretObjectKind, (id: string) => string[]> = {
  connection: (id) => CONNECTION_SECRET_FIELDS.map((f) => CONNECTION_SECRET_KEYS[f](id)),
  key: (id) => [`key:${id}:private`, `key:${id}:public`, `key:${id}:passphrase`],
  identity: (id) => [`identity:${id}:password`, identityTotpKey(id)],
};

export const secretKeysFor = (kind: SecretObjectKind, id: string): string[] => SECRET_KEYS[kind](id);

export const secretKeysOfObjects = (idsOf: (kind: SecretObjectKind) => string[]): string[] =>
  SECRET_OBJECT_KINDS.flatMap((kind) => idsOf(kind).flatMap((id) => secretKeysFor(kind, id)));

/** False for secrets that stay personal (PERSONAL_ONLY_SECRET_TYPES). */
export function teamBound(localKey: string): boolean {
  const type = teamSecretFromLocalKey(localKey)?.secretType;
  return !type || !PERSONAL_ONLY_SECRET_TYPES.has(type);
}

/** The keys a team can hold for one object: every secret but the personal-only ones. */
export const teamSecretKeysFor = (kind: SecretObjectKind, id: string): string[] =>
  secretKeysFor(kind, id).filter(teamBound);

export const teamSecretKeysOfObjects = (idsOf: (kind: SecretObjectKind) => string[]): string[] =>
  secretKeysOfObjects(idsOf).filter(teamBound);

export function secretObjectKindOf(secretType: TeamSecretType): SecretObjectKind {
  if (secretType === "identity_password" || secretType === "identity_totp") return "identity";
  return secretType.startsWith("key_") ? "key" : "connection";
}

export interface TeamSecretKeyParts {
  secretId: string;
  objectId: string;
  secretType: TeamSecretType;
}

export function teamSecretFromLocalKey(localKey: string): TeamSecretKeyParts | null {
  const passwordMatch = /^password:(.+)$/.exec(localKey);
  if (passwordMatch) {
    return { secretId: localKey, objectId: passwordMatch[1], secretType: "connection_password" };
  }

  // The passphrase for a connection's inline private key. Distinct from
  // `key:<key_id>:passphrase`, which belongs to a keychain key.
  const connectionPassphraseMatch = /^passphrase:(.+)$/.exec(localKey);
  if (connectionPassphraseMatch) {
    return {
      secretId: localKey,
      objectId: connectionPassphraseMatch[1],
      secretType: "connection_passphrase",
    };
  }

  const connectionKeyMatch = /^key:([^:]+)$/.exec(localKey);
  if (connectionKeyMatch) {
    return { secretId: localKey, objectId: connectionKeyMatch[1], secretType: "connection_key" };
  }

  const proxyPasswordMatch = /^proxy_password:(.+)$/.exec(localKey);
  if (proxyPasswordMatch && proxyPasswordMatch[1] !== GLOBAL_PROXY_SECRET_ID) {
    return { secretId: localKey, objectId: proxyPasswordMatch[1], secretType: "connection_proxy_password" };
  }

  const knockMatch = /^knock_sequence:(.+)$/.exec(localKey);
  if (knockMatch) return { secretId: localKey, objectId: knockMatch[1], secretType: "connection_knock_sequence" };

  const totpMatch = /^totp:(.+)$/.exec(localKey);
  if (totpMatch) return { secretId: localKey, objectId: totpMatch[1], secretType: "connection_totp" };

  const sudoMatch = /^sudo_password:(.+)$/.exec(localKey);
  if (sudoMatch) return { secretId: localKey, objectId: sudoMatch[1], secretType: "connection_sudo_password" };

  const loginSecretsMatch = /^login_secrets:(.+)$/.exec(localKey);
  if (loginSecretsMatch) return { secretId: localKey, objectId: loginSecretsMatch[1], secretType: "connection_login_secrets" };

  const identityTotpMatch = /^identity:(.+):totp$/.exec(localKey);
  if (identityTotpMatch) return { secretId: localKey, objectId: identityTotpMatch[1], secretType: "identity_totp" };

  const identityPasswordMatch = /^identity:(.+):password$/.exec(localKey);
  if (identityPasswordMatch) {
    return { secretId: localKey, objectId: identityPasswordMatch[1], secretType: "identity_password" };
  }

  const keyPartMatch = /^key:(.+):(private|public|passphrase)$/.exec(localKey);
  if (keyPartMatch) {
    return {
      secretId: localKey,
      objectId: keyPartMatch[1],
      secretType: `key_${keyPartMatch[2]}` as TeamSecretType,
    };
  }

  return null;
}

export function localSecretKeyFromTeamSecret(objectId: string, secretType: string): string | null {
  switch (secretType) {
    case "connection_password": return `password:${objectId}`;
    case "connection_key": return `key:${objectId}`;
    case "connection_passphrase": return `passphrase:${objectId}`;
    case "connection_proxy_password": return objectId === GLOBAL_PROXY_SECRET_ID ? null : proxyPasswordKey(objectId);
    case "connection_knock_sequence": return knockSequenceKey(objectId);
    case "connection_totp": return totpKey(objectId);
    case "connection_sudo_password": return sudoPasswordKey(objectId);
    case "connection_login_secrets": return loginSecretsKey(objectId);
    case "identity_password": return `identity:${objectId}:password`;
    case "identity_totp": return identityTotpKey(objectId);
    case "key_private": return `key:${objectId}:private`;
    case "key_public": return `key:${objectId}:public`;
    case "key_passphrase": return `key:${objectId}:passphrase`;
    default: return null;
  }
}
