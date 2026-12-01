import { invoke } from "@/lib/invoke";

/** A certificate authority trusted to vouch for host keys (OpenSSH `@cert-authority`). */
export interface HostAuthority {
  id: string;
  /** OpenSSH host patterns, comma-separated: `*.example.com,!bastion.example.com`. */
  patterns: string;
  /** 0 means every port. */
  port: number;
  public_key: string;
  fingerprint: string;
  comment: string;
  created_at: string;
}

export interface AuthorityImport {
  added: HostAuthority[];
  existing: number;
  skipped: number;
}

export async function listHostAuthorities(): Promise<HostAuthority[]> {
  return invoke("host_authority_list");
}

/** `null` when the same authority is already trusted for these hosts. */
export async function addHostAuthority(input: {
  patterns: string;
  port?: number;
  publicKey: string;
}): Promise<HostAuthority | null> {
  return invoke("host_authority_add", {
    patterns: input.patterns,
    port: input.port ?? null,
    publicKey: input.publicKey,
  });
}

export async function deleteHostAuthority(id: string): Promise<void> {
  return invoke("host_authority_delete", { id });
}

/** Adds the `@cert-authority` lines of ~/.ssh/known_hosts. */
export async function importHostAuthorities(): Promise<AuthorityImport> {
  return invoke("host_authority_import_openssh");
}

/** The port field's value as a port, `undefined` for blank (every port), `null` when invalid. */
export function parseAuthorityPort(text: string): number | undefined | null {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  if (!/^\d+$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return port >= 1 && port <= 65535 ? port : null;
}
