/** An OpenSSH private key file cut down to the unencrypted head that names its type. */
export function opensshKeyFile(type: string): string {
  const str = (v: string) => `\0\0\0${String.fromCharCode(v.length)}${v}`;
  const publicBlob = str(type) + str("\x07".repeat(32)) + str("ssh:");
  const body = btoa(`openssh-key-v1\0${str("none")}${str("none")}${str("")}\0\0\0\x01${str(publicBlob)}`);
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

/** What `ssh-keygen -t ed25519-sk` writes: a handle to the hardware key, no private key. */
export const SECURITY_KEY_FILE = opensshKeyFile("sk-ssh-ed25519@openssh.com");
