// Which Voltius objects came from which password manager entry. Each link keeps two
// baselines as keyed checksums (HMAC-SHA-256 with a key only this device has): the
// entry as the manager had it, and the objects as Voltius held them, at the last import
// or decision. Stored on this device only (pm_links_*), never synced, never a secret.

import type { PmSecret } from "./api";
import { PM_MANAGERS, type PmManager } from "./managers";
import type { LinkedKind } from "./mapping";

export interface PmLink {
  manager: PmManager;
  itemId: string;
  objects: { kind: LinkedKind; id: string }[];
  /** Field → checksum of the manager's value at the last sync. */
  fields: Record<string, string>;
  /** Field → checksum of Voltius's value at the last sync. */
  here: Record<string, string>;
  /** Field (or "*" for a removed entry) → checksum of a version the user chose not to take. */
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
  /** The Voltius copy was edited too since the last sync: a conflict. */
  hereChanged: boolean;
}

const MANAGERS = new Set<string>(PM_MANAGERS);
const KINDS = new Set(["key", "identity", "connection"]);
const isRecord = (v: unknown): v is Record<string, string> => !!v && typeof v === "object" && !Array.isArray(v);

function asLink(v: unknown): PmLink | null {
  if (!v || typeof v !== "object") return null;
  const l = v as Partial<PmLink>;
  const ok =
    typeof l.manager === "string" && MANAGERS.has(l.manager) && typeof l.itemId === "string" &&
    Array.isArray(l.objects) && l.objects.every((o) => o && KINDS.has(o.kind) && typeof o.id === "string") &&
    isRecord(l.fields) && isRecord(l.declined);
  return ok ? ({ ...l, here: isRecord(l.here) ? l.here : {} } as PmLink) : null;
}

/** The stored document, with anything malformed dropped. */
export function readLinkDoc(raw: unknown): PmLinkDoc {
  const links = (raw as { links?: unknown } | null)?.links;
  return { version: 1, links: Array.isArray(links) ? links.map(asLink).filter((l): l is PmLink => l !== null) : [] };
}

/**
 * The fields compared. The private key is left out: it changes only with the public
 * key, and an OpenSSH export may differ byte for byte each time it is read.
 */
export const LINK_FIELDS = ["username", "password", "totp", "publicKey", "host", "port"] as const;
export type LinkField = (typeof LINK_FIELDS)[number];

export const importLinkKey = (raw: Uint8Array): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);

/** Keyed checksums of `values`' present fields. */
export async function hashValues(
  values: Partial<Record<LinkField | "privateKey", string | number | null | undefined>>,
  key: CryptoKey,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of LINK_FIELDS) {
    const v = values[f];
    if (v === null || v === undefined || v === "") continue;
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(String(v)));
    out[f] = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return out;
}

export const hashFields = (secret: PmSecret, key: CryptoKey): Promise<Record<string, string>> => hashValues(secret, key);

/**
 * What changed in the password manager since the last sync.
 * `current`: checksums from the manager now, null when the entry is gone.
 * `voltius`: checksums of what Voltius holds now.
 */
export function changesOf(link: PmLink, current: Record<string, string> | null, voltius: Record<string, string>): FieldChange[] {
  if (current === null) {
    return link.declined["*"] === "removed" ? [] : [{ field: "*", there: "removed", hereChanged: false }];
  }
  const out: FieldChange[] = [];
  for (const field of LINK_FIELDS) {
    const now = current[field] ?? "";
    if (now === (link.fields[field] ?? "")) continue;
    if (link.declined[field] !== undefined && now === link.declined[field]) continue;
    out.push({ field, there: "changed", hereChanged: (voltius[field] ?? "") !== (link.here[field] ?? "") });
  }
  return out;
}
