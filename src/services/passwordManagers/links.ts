// Which Voltius objects came from which password manager entry, and the SHA-256 of
// each field as last taken over. Stored on this device only (pm_links_*), never synced,
// never holding a secret.

import type { PmManager, PmSecret } from "./api";
import type { LinkedKind } from "./mapping";

export interface PmLink {
  manager: PmManager;
  itemId: string;
  objects: { kind: LinkedKind; id: string }[];
  /** Field → hash of the value Voltius holds from this entry. */
  fields: Record<string, string>;
  /** Field → hash of a version the user chose not to take; not reported again. */
  declined: Record<string, string>;
  lastChecked?: string;
}

export interface PmLinkDoc {
  version: 1;
  links: PmLink[];
}

export interface FieldChange {
  /** A field name, or "*" when the whole entry is gone. */
  field: string;
  there: "changed" | "removed";
  /** The Voltius copy was edited too since it was taken over: a conflict. */
  hereChanged: boolean;
}

const MANAGERS = new Set(["onepassword", "bitwarden"]);
const KINDS = new Set(["key", "identity", "connection"]);

function isLink(v: unknown): v is PmLink {
  if (!v || typeof v !== "object") return false;
  const l = v as Partial<PmLink>;
  return (
    typeof l.manager === "string" && MANAGERS.has(l.manager) && typeof l.itemId === "string" &&
    Array.isArray(l.objects) && l.objects.every((o) => o && KINDS.has(o.kind) && typeof o.id === "string") &&
    !!l.fields && typeof l.fields === "object" && !!l.declined && typeof l.declined === "object"
  );
}

/** The stored document, with anything malformed dropped. */
export function readLinkDoc(raw: unknown): PmLinkDoc {
  const links = (raw as { links?: unknown } | null)?.links;
  return { version: 1, links: Array.isArray(links) ? links.filter(isLink) : [] };
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The fields this module compares, in a stable order. */
export const LINK_FIELDS = ["username", "password", "totp", "privateKey", "publicKey", "host", "port"] as const;
export type LinkField = (typeof LINK_FIELDS)[number];

/** Hashes of `values`' present fields. */
export async function hashValues(values: Partial<Record<LinkField, string | number | null | undefined>>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of LINK_FIELDS) {
    const v = values[f];
    if (v !== null && v !== undefined && v !== "") out[f] = await sha256(String(v));
  }
  return out;
}

export const hashFields = (secret: PmSecret): Promise<Record<string, string>> => hashValues(secret);

/**
 * What changed in the password manager since Voltius took the entry over.
 * `current`: hashes from the manager now, null when the entry is gone.
 * `voltius`: hashes of what Voltius holds now.
 */
export function changesOf(link: PmLink, current: Record<string, string> | null, voltius: Record<string, string>): FieldChange[] {
  if (current === null) return [{ field: "*", there: "removed", hereChanged: false }];
  const fields = new Set([...Object.keys(link.fields), ...Object.keys(current)]);
  const out: FieldChange[] = [];
  for (const field of LINK_FIELDS) {
    if (!fields.has(field)) continue;
    const now = current[field] ?? "";
    if (now === (link.fields[field] ?? "")) continue;
    if (link.declined[field] !== undefined && now === link.declined[field]) continue;
    out.push({ field, there: "changed", hereChanged: (voltius[field] ?? "") !== (link.fields[field] ?? "") });
  }
  return out;
}
