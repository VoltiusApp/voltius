// ─────────────────────────────────────────────────────────────────
// SSH key detection
// ─────────────────────────────────────────────────────────────────

export const PUB_TYPE_MAP: Record<string, string> = {
  "ssh-ed25519": "ED25519",
  "ssh-rsa": "RSA",
  "ecdsa-sha2-nistp256": "ECDSA P-256",
  "ecdsa-sha2-nistp384": "ECDSA P-384",
  "ecdsa-sha2-nistp521": "ECDSA P-521",
  "ssh-dss": "DSA",
};

const OPENSSH_HEADER = "-----BEGIN OPENSSH PRIVATE KEY-----";
const OPENSSH_FOOTER = "-----END OPENSSH PRIVATE KEY-----";
/** i18n key, shared with the sign-in error. */
export const SECURITY_KEY_ERROR = "errors.ssh-security-key-unsupported";

/** The algorithm a complete OpenSSH key file names in its unencrypted head; null when it can't be read. */
function opensshKeyType(pk: string): string | null {
  try {
    const bin = atob(pk.slice(OPENSSH_HEADER.length, pk.indexOf(OPENSSH_FOOTER)).replace(/\s/g, ""));

    const magic = "openssh-key-v1\0";
    if (!bin.startsWith(magic)) return null;

    const u32 = (p: number) =>
      (((bin.charCodeAt(p) << 24) | (bin.charCodeAt(p + 1) << 16) |
        (bin.charCodeAt(p + 2) << 8) | bin.charCodeAt(p + 3)) >>> 0);
    const skipStr = (p: number) => p + 4 + u32(p);

    let pos = magic.length;
    pos = skipStr(pos); // cipher
    pos = skipStr(pos); // kdf
    pos = skipStr(pos); // kdf options
    pos += 4;           // num keys

    pos += 4;           // skip pubkey block length
    const typeLen = u32(pos);
    pos += 4;
    return bin.slice(pos, pos + typeLen);
  } catch {
    return null;
  }
}

export function detectKeyInfo(
  privateKey: string,
  publicKey: string,
): { type: string | null; valid: boolean; /** i18n key */ errorKey?: string } {
  const pk = privateKey.trim();
  if (!pk) return { type: null, valid: true };

  const pemTypes: [string, string, string][] = [
    ["-----BEGIN RSA PRIVATE KEY-----", "-----END RSA PRIVATE KEY-----", "RSA"],
    ["-----BEGIN EC PRIVATE KEY-----", "-----END EC PRIVATE KEY-----", "ECDSA"],
    ["-----BEGIN DSA PRIVATE KEY-----", "-----END DSA PRIVATE KEY-----", "DSA"],
    ["-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY-----", "PKCS8"],
  ];
  for (const [header, footer, type] of pemTypes) {
    if (pk.startsWith(header)) {
      return { type, valid: pk.includes(footer) };
    }
  }

  const incomplete = { type: null, valid: false, errorKey: "keychain.keyForm.incompleteKey" };

  const ppk = pk.match(/^PuTTY-User-Key-File-\d+: (\S+)/);
  if (ppk) return /^Private-MAC: /m.test(pk) ? { type: PUB_TYPE_MAP[ppk[1]] ?? ppk[1], valid: true } : incomplete;

  if (pk.startsWith(OPENSSH_HEADER)) {
    if (!pk.includes(OPENSSH_FOOTER)) return incomplete;

    const keyType = opensshKeyType(pk);
    if (keyType?.startsWith("sk-")) return { type: keyType, valid: false, errorKey: SECURITY_KEY_ERROR };

    const pub = publicKey.trim();
    for (const [prefix, type] of Object.entries(PUB_TYPE_MAP)) {
      if (pub.startsWith(prefix)) return { type, valid: true };
    }

    return { type: keyType === null ? "OpenSSH" : PUB_TYPE_MAP[keyType] ?? keyType, valid: true };
  }

  return { type: null, valid: false, errorKey: "keychain.keyForm.unrecognizedKey" };
}

/**
 * True for the file `ssh-keygen -t ed25519-sk` writes: a handle to a FIDO2
 * hardware key, which Voltius cannot sign with.
 */
export function isSecurityKeyFile(privateKey: string): boolean {
  return detectKeyInfo(privateKey, "").errorKey === SECURITY_KEY_ERROR;
}
