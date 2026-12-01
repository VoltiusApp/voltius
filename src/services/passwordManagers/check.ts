// Checking imported entries against their password manager, and taking over (or
// declining) what changed there. Nothing is written without the user's choice.

import { connectionToFormData, useConnectionStore } from "@/stores/connectionStore";
import { identityToFormData, useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";
import { readSecretAt, removeSecretAt, teamIdOfVault, writeSecretAt } from "@/services/secretRouting";
import { identityTotpKey, totpKey } from "@/services/teamVaultSecretKeys";
import { decodeStoredTotp, encodeStoredTotp } from "@/services/totpSecret";
import { pmLinksLoad, pmLinksSave, pmList, pmRead, pmStatus, type PmManager, type PmSecret, type PmState } from "./api";
import { changesOf, hashFields, hashValues, readLinkDoc, type FieldChange, type LinkField, type PmLink, type PmLinkDoc } from "./links";

export interface PendingChange {
  link: PmLink;
  changes: FieldChange[];
  /** The entry as the manager has it now; null when it is gone. */
  secret: PmSecret | null;
}

export const loadLinkDoc = async (): Promise<PmLinkDoc> => readLinkDoc(await pmLinksLoad());
export const saveLinkDoc = (doc: PmLinkDoc): Promise<void> => pmLinksSave(doc);

const sameLink = (a: PmLink, b: PmLink) => a.manager === b.manager && a.itemId === b.itemId;

/** What Voltius holds now for the link's objects, as field values. */
async function voltiusValues(link: PmLink): Promise<Partial<Record<LinkField, string | number>>> {
  const values: Partial<Record<LinkField, string | number>> = {};
  for (const { kind, id } of link.objects) {
    if (kind === "connection") {
      const c = useConnectionStore.getState().connections.find((x) => x.id === id);
      if (!c) continue;
      const team = teamIdOfVault(c.vault_id);
      Object.assign(values, { username: c.username, host: c.host, port: c.port });
      values.password = (await readSecretAt(team, `password:${id}`)) ?? undefined;
      values.totp = decodeStoredTotp(await readSecretAt(team, totpKey(id)))?.secret;
    } else if (kind === "identity") {
      const i = useIdentityStore.getState().identities.find((x) => x.id === id);
      if (!i) continue;
      const team = teamIdOfVault(i.vault_id);
      values.username = i.username;
      values.password = (await readSecretAt(team, `identity:${id}:password`)) ?? undefined;
      values.totp = decodeStoredTotp(await readSecretAt(team, identityTotpKey(id)))?.secret;
    } else {
      const team = teamIdOfVault(useKeyVault(id));
      values.privateKey = (await readSecretAt(team, `key:${id}:private`)) ?? undefined;
      values.publicKey = (await readSecretAt(team, `key:${id}:public`)) ?? undefined;
    }
  }
  return values;
}

function useKeyVault(id: string): string | undefined {
  return useKeyStore.getState().keys.find((k) => k.id === id)?.vault_id;
}

/** `quiet`: a background check; a locked manager is skipped, never asked to unlock. */
export async function checkManager(manager: PmManager, quiet: boolean): Promise<{ state: PmState; pending: PendingChange[] }> {
  const { state } = await pmStatus(manager, quiet);
  if (state !== "unlocked") return { state, pending: [] };
  const doc = await loadLinkDoc();
  const links = doc.links.filter((l) => l.manager === manager);
  if (links.length === 0) return { state, pending: [] };
  const present = new Set((await pmList(manager, quiet)).map((i) => i.id));
  const pending: PendingChange[] = [];
  const now = new Date().toISOString();
  for (const link of links) {
    const secret = present.has(link.itemId) ? await pmRead(manager, link.itemId, quiet) : null;
    const current = secret ? await hashFields(secret) : null;
    const changes = changesOf(link, current, await hashValues(await voltiusValues(link)));
    if (changes.length > 0) pending.push({ link, changes, secret });
    link.lastChecked = now;
  }
  await saveLinkDoc(doc);
  return { state, pending };
}

async function writeField(link: PmLink, field: LinkField, secret: PmSecret): Promise<void> {
  const value = secret[field];
  const text = value === null || value === undefined ? "" : String(value);
  for (const { kind, id } of link.objects) {
    if (kind === "connection") {
      const c = useConnectionStore.getState().connections.find((x) => x.id === id);
      if (!c) continue;
      const team = teamIdOfVault(c.vault_id);
      if (field === "username" || field === "host" || field === "port") {
        const patch = field === "port" ? { port: Number(text) || 22 } : { [field]: text };
        await useConnectionStore.getState().updateConnection(id, { ...connectionToFormData(c), ...patch });
      } else if (field === "password") {
        await (text ? writeSecretAt(team, `password:${id}`, text) : removeSecretAt(team, `password:${id}`));
      } else if (field === "totp" && team === null) {
        const old = decodeStoredTotp(await readSecretAt(null, totpKey(id)));
        await (text ? writeSecretAt(null, totpKey(id), encodeStoredTotp({ secret: text, autofill: old?.autofill ?? false })) : removeSecretAt(null, totpKey(id)));
      }
    } else if (kind === "identity") {
      const i = useIdentityStore.getState().identities.find((x) => x.id === id);
      if (!i) continue;
      const team = teamIdOfVault(i.vault_id);
      if (field === "username") {
        await useIdentityStore.getState().updateIdentity(id, { ...identityToFormData(i), username: text });
      } else if (field === "password") {
        const key = `identity:${id}:password`;
        await (text ? writeSecretAt(team, key, text) : removeSecretAt(team, key));
      } else if (field === "totp" && team === null) {
        const old = decodeStoredTotp(await readSecretAt(null, identityTotpKey(id)));
        await (text ? writeSecretAt(null, identityTotpKey(id), encodeStoredTotp({ secret: text, autofill: old?.autofill ?? false })) : removeSecretAt(null, identityTotpKey(id)));
      }
    } else if (field === "privateKey" || field === "publicKey") {
      const team = teamIdOfVault(useKeyVault(id));
      const key = `key:${id}:${field === "privateKey" ? "private" : "public"}`;
      await (text ? writeSecretAt(team, key, text) : removeSecretAt(team, key));
    }
  }
}

/**
 * Takes over the fields marked true and records the others as declined, so the same
 * version is not reported again. For a removed entry, `"*": true` drops the link.
 */
export async function applyDecision(change: PendingChange, accept: Record<string, boolean>): Promise<void> {
  const doc = await loadLinkDoc();
  const link = doc.links.find((l) => sameLink(l, change.link));
  if (!link) return;
  if (!change.secret) {
    if (accept["*"]) doc.links = doc.links.filter((l) => l !== link);
    await saveLinkDoc(doc);
    return;
  }
  const current = await hashFields(change.secret);
  for (const { field } of change.changes) {
    const f = field as LinkField;
    if (accept[field]) {
      await writeField(link, f, change.secret);
      if (current[f] === undefined) delete link.fields[f];
      else link.fields[f] = current[f];
      delete link.declined[f];
    } else {
      link.declined[f] = current[f] ?? "";
    }
  }
  await saveLinkDoc(doc);
}

/** Forgets every link to `manager`: the imported objects stay. */
export async function unlinkManager(manager: PmManager): Promise<void> {
  const doc = await loadLinkDoc();
  doc.links = doc.links.filter((l) => l.manager !== manager);
  await saveLinkDoc(doc);
}

/** Records the links for freshly imported entries. */
export async function addLinks(links: PmLink[]): Promise<void> {
  const doc = await loadLinkDoc();
  doc.links = [...doc.links.filter((l) => !links.some((n) => sameLink(l, n))), ...links];
  await saveLinkDoc(doc);
}
