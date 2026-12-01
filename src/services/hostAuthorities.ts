import { invoke } from "@/lib/invoke";
import { assertNotPreviewing } from "@/services/previewGuard";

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

/** `port` 0 trusts it on every port. `null` when the same authority is already trusted for these hosts. */
export async function addHostAuthority(input: {
  patterns: string;
  port: number;
  publicKey: string;
}): Promise<HostAuthority | null> {
  assertNotPreviewing();
  return invoke("host_authority_add", {
    patterns: input.patterns,
    port: input.port,
    publicKey: input.publicKey,
  });
}

export async function deleteHostAuthority(id: string): Promise<void> {
  assertNotPreviewing();
  return invoke("host_authority_delete", { id });
}

/** Adds the `@cert-authority` lines of ~/.ssh/known_hosts. */
export async function importHostAuthorities(): Promise<AuthorityImport> {
  assertNotPreviewing();
  return invoke("host_authority_import_openssh");
}

/** Adds the `@cert-authority` lines of a known_hosts file's `text`. */
export async function importHostAuthoritiesText(text: string): Promise<AuthorityImport> {
  assertNotPreviewing();
  return invoke("host_authority_import_text", { text });
}

export const DEFAULT_AUTHORITY_PORT = 22;

/** The port field's value as a port, 22 for blank as in OpenSSH, `null` when invalid. */
export function parseAuthorityPort(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return DEFAULT_AUTHORITY_PORT;
  if (!/^\d+$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return port >= 1 && port <= 65535 ? port : null;
}

export function displayPatterns(patterns: string): string {
  return patterns.split(",").map((p) => p.trim()).join(", ");
}
