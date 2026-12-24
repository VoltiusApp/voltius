import { isAdminDefaulted } from "@/stores/adminDefaultsStore";
import { isEnforcedLock } from "@/stores/policyStore";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { deletePath, getPath, hasPath, setPath } from "@/utils/dotPath";
import { USER_DATA_HANDLERS } from "./registry";
import { domainOf, keysForDomain, relPath, relPaths, SETTING_KEYS, type SettingKeyDef } from "./settingKeys";
import type { UserDataBundle, UserDataSection } from "./formats";

// The domain pass shared by filterOutgoing and filterIncoming: drop every
// section whose domain toggle is off.
function keepSyncedSections(bundle: UserDataBundle): UserDataBundle {
  const { isDomainSynced } = useSyncPrefsStore.getState();
  const sections: Record<string, UserDataSection> = {};
  for (const [key, section] of Object.entries(bundle.sections)) {
    if (isDomainSynced(key)) sections[key] = section;
  }
  return { ...bundle, sections };
}

/**
 * A copy of the bundle whose sections can be edited without touching the
 * caller's. `keepSyncedSections` retains the original section objects by
 * reference; the data is JSON by construction (it is written to settings.json),
 * so a round-trip is a sound deep copy and needs no environment support.
 */
function editableSections(bundle: UserDataBundle, domains: Iterable<string>): UserDataBundle {
  const sections = { ...bundle.sections };
  for (const domain of domains) {
    const section = sections[domain];
    if (section) sections[domain] = { ...section, data: JSON.parse(JSON.stringify(section.data)) };
  }
  return { ...bundle, sections };
}

function heldBack(keys: SettingKeyDef[]): SettingKeyDef[] {
  const { isSettingSynced } = useSyncPrefsStore.getState();
  return keys.filter((k) => !isSettingSynced(k.id) || isEnforcedLock(k.id));
}

const notSyncedKeys = (): SettingKeyDef[] => heldBack(SETTING_KEYS);

function adminDefaultedKeys(): SettingKeyDef[] {
  return SETTING_KEYS.filter((k) => isAdminDefaulted(k.id));
}

// Shared by stripHeldBackKeys and restoreLocal: select the not-synced keys
// whose domain is present in the bundle, and make those domains' sections
// editable. Both callers then walk `keys` to apply their own per-key rule.
function heldBackEntries(
  bundle: UserDataBundle,
  held: SettingKeyDef[] = notSyncedKeys(),
): { keys: SettingKeyDef[]; out: UserDataBundle } {
  const keys = held.filter((k) => bundle.sections[domainOf(k.id)]);
  const out = keys.length === 0 ? bundle : editableSections(bundle, new Set(keys.map((k) => domainOf(k.id))));
  return { keys, out };
}

function stripHeldBackKeys(bundle: UserDataBundle, held?: SettingKeyDef[]): UserDataBundle {
  const { keys, out } = heldBackEntries(bundle, held);
  for (const key of keys) for (const path of relPaths(key)) deletePath(out.sections[domainOf(key.id)].data, path);
  return out;
}

function toWire(bundle: UserDataBundle): UserDataBundle {
  const sections = { ...bundle.sections };
  for (const h of USER_DATA_HANDLERS) {
    const section = sections[h.key];
    if (!section || !h.toWire) continue;
    const data = h.toWire(section.data);
    if (data !== section.data) sections[h.key] = { ...section, data };
  }
  return { ...bundle, sections };
}

/**
 * The bundle as it may leave this device. Written to settings.json before
 * `backup_export` reads it, so a switched-off domain — and any individual
 * setting held back inside a domain that is still syncing — never enters the
 * blob. The guarantee is the filter, not the push trigger. Admin-defaulted
 * keys are withheld too, so a company default never spreads to other devices.
 */
export function filterOutgoing(bundle: UserDataBundle): UserDataBundle {
  return stripHeldBackKeys(toWire(keepSyncedSections(bundle)), [...notSyncedKeys(), ...adminDefaultedKeys()]);
}

/**
 * A remote bundle as this device may consider it. Switched-off sections are
 * dropped before the merge, so remote values neither win nor reach the stores.
 *
 * Individual held-back keys are deliberately NOT deleted here: an absent leaf
 * is not "no value" to every importer (`appSettings.import` reads
 * `d.terminal.preferredShell ?? null` inside `if (d.terminal)`), so the apply
 * side re-injects local values instead — see `restoreLocal`.
 */
export function filterIncoming(bundle: UserDataBundle): UserDataBundle {
  return keepSyncedSections(bundle);
}

/**
 * The merged bundle as it may be APPLIED to this device's stores: every
 * held-back path carries this device's own value again, whatever the merge
 * decided. Never applied to the copy written to settings.json — that file is a
 * cache of the merge, and the next push rebuilds it from the stores through
 * `filterOutgoing`.
 */
export function restoreLocal(bundle: UserDataBundle): UserDataBundle {
  const { keys, out } = heldBackEntries(bundle);
  const localByDomain = new Map<string, unknown>();

  for (const key of keys) {
    const domain = domainOf(key.id);
    if (!localByDomain.has(domain)) {
      localByDomain.set(domain, USER_DATA_HANDLERS.find((h) => h.key === domain)?.export());
    }
    const local = localByDomain.get(domain);
    const rel = relPath(key.id);
    const data = out.sections[domain].data;
    for (const path of relPaths(key)) deletePath(data, path);
    // Delete rather than set-undefined when this device has no value: a toggle
    // the user never changed has no entry, and leaving the remote's value in
    // place would apply exactly what the user held back.
    if (hasPath(local, rel)) setPath(data, rel, getPath(local, rel));
  }
  return out;
}

/**
 * Keys this device is holding back inside a domain that is otherwise syncing.
 * Empty when the domain itself is off — there the domain toggle is the whole
 * story, and listing every key under it would be noise.
 *
 * Exported for the Settings UI: it shares `isSettingSynced` with the filter,
 * so for a domain that is syncing the two cannot disagree on what "held
 * back" means.
 */
export function heldBackKeys(domain: string): SettingKeyDef[] {
  if (!useSyncPrefsStore.getState().isDomainSynced(domain)) return [];
  return heldBack(keysForDomain(domain));
}
