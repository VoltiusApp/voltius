// Checking imported entries against their password manager, and taking over (or
// declining) what changed there. Nothing is written without the user's choice.

import { connectionToFormData, useConnectionStore } from "@/stores/connectionStore";
import { identityToFormData, useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";
import { getLocalSecret, storeLocalSecret } from "@/services/vault";
import { readSecretAt, removeSecretAt, teamIdOfVault, writeSecretAt } from "@/services/secretRouting";
import { identityTotpKey, totpKey } from "@/services/teamVaultSecretKeys";
import { decodeStoredTotp, encodeStoredTotp } from "@/services/totpSecret";
import { base64ToBytes, bytesToBase64 } from "@/utils/base64";
import { pmLinksLoad, pmLinksSave, pmList, pmRead, pmStatus, type PmManager, type PmSecret, type PmState } from "./api";
import { changesOf, hashFields, hashValues, importLinkKey, readLinkDoc, type FieldChange, type LinkField, type PmLink, type PmLinkDoc } from "./links";
import type { LinkedKind } from "./mapping";

export interface PendingChange {
  link: PmLink;
  changes: FieldChange[];
  /** The entry as the manager has it now; null when it is gone. */
  secret: PmSecret | null;
}

// ─── The link document, one change at a time ────────────────────────────────

let queue: Promise<unknown> = Promise.resolve();

/** Runs `change` on the freshly loaded document and saves it; changes never overlap. */
function withDoc<T>(change: (doc: PmLinkDoc) => T | Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const doc = readLinkDoc(await pmLinksLoad());
    const result = await change(doc);
    await pmLinksSave(doc);
    return result;
  });
  queue = run.catch(() => undefined);
  return run;
}

export const loadLinkDoc = async (): Promise<PmLinkDoc> => readLinkDoc(await pmLinksLoad());

const LINK_KEY = "password_managers:link_key";
let linkKey: Promise<CryptoKey> | null = null;

/** The device-only key the checksums are made with, created on first use. */
function deviceLinkKey(): Promise<CryptoKey> {
  linkKey ??= (async () => {
    let raw = await getLocalSecret(LINK_KEY);
    if (!raw) {
      raw = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
      await storeLocalSecret(LINK_KEY, raw);
    }
    return importLinkKey(base64ToBytes(raw));
  })().catch((e) => {
    linkKey = null;
    throw e;
  });
  return linkKey;
}

// ─── Voltius objects, personal or team ──────────────────────────────────────

interface Found {
  item: { id: string; vault_id?: string | null } & Record<string, unknown>;
  team: string | null;
}

function findIn<T extends { id: string; vault_id?: string | null }>(own: T[], teams: Record<string, T[]> | undefined, id: string): Found | null {
  const mine = own.find((x) => x.id === id);
  if (mine) return { item: mine as Found["item"], team: teamIdOfVault(mine.vault_id) };
  for (const [team, items] of Object.entries(teams ?? {})) {
    const hit = items.find((x) => x.id === id);
    if (hit) return { item: hit as Found["item"], team };
  }
  return null;
}

export function findObject(kind: LinkedKind, id: string): Found | null {
  if (kind === "connection") {
    const s = useConnectionStore.getState();
    return findIn(s.connections, s.teamConnections, id);
  }
  if (kind === "identity") {
    const s = useIdentityStore.getState();
    return findIn(s.identities, s.teamIdentities, id);
  }
  const s = useKeyStore.getState();
  return findIn(s.keys, s.teamKeys, id);
}

/** What Voltius holds now for the link's objects. */
async function voltiusValues(link: PmLink): Promise<Partial<Record<LinkField, string | number>>> {
  const values: Partial<Record<LinkField, string | number>> = {};
  const read = async (team: string | null, key: string) => (await readSecretAt(team, key)) ?? undefined;
  for (const { kind, id } of link.objects) {
    const found = findObject(kind, id);
    if (!found) continue;
    const { item, team } = found;
    if (kind === "connection") {
      Object.assign(values, { username: item.username, host: item.host, port: item.port });
      values.password = await read(team, `password:${id}`);
      values.totp = decodeStoredTotp(await readSecretAt(team, totpKey(id)))?.secret;
    } else if (kind === "identity") {
      values.username = item.username as string;
      values.password = await read(team, `identity:${id}:password`);
      values.totp = decodeStoredTotp(await readSecretAt(team, identityTotpKey(id)))?.secret;
    } else {
      values.publicKey = await read(team, `key:${id}:public`);
    }
  }
  return values;
}

/** A link for a freshly imported entry: both baselines taken now, so nothing differs yet. */
export async function newLink(manager: PmManager, itemId: string, objects: PmLink["objects"], secret: PmSecret): Promise<PmLink> {
  const key = await deviceLinkKey();
  const link: PmLink = { manager, itemId, objects, fields: await hashFields(secret, key), here: {}, declined: {} };
  link.here = await hashValues(await voltiusValues(link), key);
  return link;
}

const sameLink = (a: PmLink, b: PmLink) => a.manager === b.manager && a.itemId === b.itemId;

// ─── Checking ────────────────────────────────────────────────────────────────

/** `quiet`: a background check; a locked manager is skipped, never asked to unlock. */
export async function checkManager(manager: PmManager, quiet: boolean): Promise<{ state: PmState; pending: PendingChange[] }> {
  const { state } = await pmStatus(manager, quiet);
  if (state !== "unlocked") return { state, pending: [] };
  const ours = (await loadLinkDoc()).links.filter((l) => l.manager === manager);
  if (ours.length === 0) return { state, pending: [] };

  // The slow part (one CLI call per entry) runs outside the document lock.
  const present = new Set((await pmList(manager, quiet)).map((i) => i.id));
  const read = new Map<string, PmSecret | null>();
  for (const link of ours) read.set(link.itemId, present.has(link.itemId) ? await pmRead(manager, link.itemId, quiet) : null);
  const key = await deviceLinkKey();

  return withDoc(async (doc) => {
    const pending: PendingChange[] = [];
    const now = new Date().toISOString();
    const kept: PmLink[] = [];
    for (const link of doc.links) {
      if (link.manager !== manager || !read.has(link.itemId)) {
        kept.push(link);
        continue;
      }
      // An object deleted in Voltius takes its link with it.
      link.objects = link.objects.filter((o) => findObject(o.kind, o.id) !== null);
      if (link.objects.length === 0) continue;
      kept.push(link);
      const secret = read.get(link.itemId) ?? null;
      const current = secret ? await hashFields(secret, key) : null;
      const changes = changesOf(link, current, await hashValues(await voltiusValues(link), key));
      if (changes.length > 0) pending.push({ link: structuredClone(link), changes, secret });
      link.lastChecked = now;
    }
    doc.links = kept;
    return { state, pending };
  });
}

// ─── Deciding ────────────────────────────────────────────────────────────────

const writeOrRemove = (team: string | null, key: string, text: string) =>
  text ? writeSecretAt(team, key, text) : removeSecretAt(team, key);

/** Writes `field` from `secret` to the link's objects; false when nothing could be written. */
async function writeField(link: PmLink, field: LinkField, secret: PmSecret): Promise<boolean> {
  const value = secret[field];
  const text = value === null || value === undefined ? "" : String(value);
  let wrote = false;
  for (const { kind, id } of link.objects) {
    const found = findObject(kind, id);
    if (!found) continue;
    const { item, team } = found;
    if (kind === "connection") {
      if (field === "username" || field === "host" || field === "port") {
        const patch = field === "port" ? { port: Number(text) || 22 } : { [field]: text };
        await useConnectionStore.getState().updateConnection(id, { ...connectionToFormData(item as never), ...patch });
      } else if (field === "password") {
        await writeOrRemove(team, `password:${id}`, text);
      } else if (field === "totp") {
        if (team !== null) continue; // TOTP stays personal
        const old = decodeStoredTotp(await readSecretAt(null, totpKey(id)));
        await writeOrRemove(null, totpKey(id), text && encodeStoredTotp({ secret: text, autofill: old?.autofill ?? false }));
      } else continue;
    } else if (kind === "identity") {
      if (field === "username") {
        await useIdentityStore.getState().updateIdentity(id, { ...identityToFormData(item as never), username: text });
      } else if (field === "password") {
        await writeOrRemove(team, `identity:${id}:password`, text);
      } else if (field === "totp") {
        if (team !== null) continue;
        const old = decodeStoredTotp(await readSecretAt(null, identityTotpKey(id)));
        await writeOrRemove(null, identityTotpKey(id), text && encodeStoredTotp({ secret: text, autofill: old?.autofill ?? false }));
      } else continue;
    } else if (field === "publicKey") {
      // A new key pair: the private half goes along.
      await writeOrRemove(team, `key:${id}:private`, secret.privateKey ?? "");
      await writeOrRemove(team, `key:${id}:public`, text);
    } else continue;
    wrote = true;
  }
  return wrote;
}

/**
 * Takes over the fields marked true and records the others as declined, so the same
 * version is not reported again. For a removed entry, `"*": true` drops the link and
 * `"*": false` keeps it without asking again.
 */
export async function applyDecision(change: PendingChange, accept: Record<string, boolean>): Promise<void> {
  const key = await deviceLinkKey();
  const current = change.secret ? await hashFields(change.secret, key) : null;
  await withDoc(async (doc) => {
    const link = doc.links.find((l) => sameLink(l, change.link));
    if (!link) return;
    if (!change.secret || !current) {
      if (accept["*"]) doc.links = doc.links.filter((l) => l !== link);
      else link.declined["*"] = "removed";
      return;
    }
    for (const { field } of change.changes) {
      const f = field as LinkField;
      if (accept[field]) {
        if (!(await writeField(link, f, change.secret))) continue; // nothing written: still pending
        if (current[f] === undefined) delete link.fields[f];
        else link.fields[f] = current[f];
        delete link.declined[f];
      } else {
        link.declined[f] = current[f] ?? "";
      }
    }
    link.here = await hashValues(await voltiusValues(link), key);
  });
}

/** Forgets every link to `manager`: the imported objects stay. */
export function unlinkManager(manager: PmManager): Promise<void> {
  return withDoc((doc) => {
    doc.links = doc.links.filter((l) => l.manager !== manager);
  });
}

/** Records the links for freshly imported entries. */
export function addLinks(links: PmLink[]): Promise<void> {
  return withDoc((doc) => {
    doc.links = [...doc.links.filter((l) => !links.some((n) => sameLink(l, n))), ...links];
  });
}
