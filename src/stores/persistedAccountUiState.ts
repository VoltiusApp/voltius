interface PersistedAccountStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Zustand stores whose persisted state belongs to one account. Their contents
 * are not, by themselves, restored from the server, so switching accounts has to
 * move them by hand: cleared for the incoming account, and stashed for the
 * outgoing one — dropping them outright would hide every host filed under a
 * user-created vault.
 *
 * A store belongs here when its contents name the account's own things — its
 * vaults, teams, hosts, teammates, sessions. Device preferences (UI scale,
 * theme, poll intervals, which plugins are exposed to MCP) do not: they follow
 * the machine, not the person signed in on it.
 */
export const ACCOUNT_SCOPED_STORAGE_KEYS = [
  // The vault list rides the sync blob now, so parking it only spares the sidebar
  // a pull's worth of emptiness — but `selectedVaultIds` has no other way home.
  "voltius-vaults",
  "voltius-teams",
  // Teammates this account invited, by handle.
  "voltius-recent-people",
  // Commands typed into this account's sessions, and their unsent input buffers.
  "voltius-command-history",
  // Query tabs and executed SQL, keyed by this account's database hosts.
  "voltius-database-workbench",
  // Open tabs, which name this account's connections and sessions.
  "voltius-workspace-snapshot",
  // Session manifests published by this account's other devices.
  "voltius-cross-device-sessions",
  // Recent snippet runs, keyed by connection.
  "voltius-snippet-recent",
  // Snippet variable values remembered per connection — often credentials.
  "voltius-host-command-vars",
  // Keychain entries a team offboarding wipe failed to delete, named by this
  // account's object ids. Only this account can retry them — the next one would
  // either find nothing or, on a team it still belongs to, delete a live vault's
  // credentials.
  "voltius-pending-secret-wipe",
  // Local secrets a personal→team move of this account's objects failed to
  // upload. The next account has no business retrying another account's upload.
  "voltius-pending-team-secret-upload",
  // Which identity this account chose per shared host: ids only, never secrets.
  "voltius-identity-picks",
  // The validated, merged team policy layer, so it applies before the first team fetch.
  "voltius-team-policy",
  // This account's other devices met on the local network, by name.
  "voltius-lan-sync-devices",
  // Team audit events awaiting delivery; they may only ever be sent with this account's session.
  "voltius-audit-outbox",
  // Saved SFTP pairs, which name this account's hosts and its folders on them.
  "voltius-sftp-pairs",
  // The last SFTP pairs opened here, which name the same.
  "voltius-sftp-recent-pairs",
  // The host tree panel, which names this account's collapsed folders.
  "voltius-host-tree",
];

/**
 * The local clock for the app-settings sync payload. Unlike the keys above it is
 * cleared without ever being restored: it exists only to win or lose a
 * last-write-wins merge, and one account's newer stamp would make the incoming
 * account's own settings look stale and never apply.
 */
export const ACCOUNT_SCOPED_RESET_KEYS = [
  "voltius-app-settings-ts",
  // Every entity clock of each nearby device: too large to park, rebuilt by the next merge.
  "voltius-lan-sync-clocks",
];

/**
 * Knowingly left out: `voltius-local-audit-logs`. It is account data, but it is
 * read strictly by vault id — ids the next account cannot hold — so it is
 * residue rather than a leak, and it runs to ~1 MB per vault, which is far too
 * much to park inside a keychain entry (the Linux keyring's default per-user
 * quota is 20 KB in total). It wants per-account namespacing instead.
 */

/**
 * Persisted state that deliberately stays put across a sign-out or a switch: it
 * describes the machine and how this person likes it set up, not the account.
 * Listed rather than assumed so the guard test can insist that every persisted
 * store is classified one way or the other.
 */
export const DEVICE_SCOPED_STORAGE_KEYS = [
  "voltius-ui",
  "voltius-theme",
  "voltius-locale",
  "voltius-security",
  "voltius-shortcuts",
  "voltius-sftp-settings",
  "voltius-terminal-settings",
  "voltius-toggle-settings",
  // Marks which toggle values are admin defaults; it follows voltius-toggle-settings, which is device-scoped.
  "voltius-admin-defaults",
  "voltius-connectivity-settings",
  // Syncs through appSettings like voltius-shortcuts; the local copy is this device's.
  "voltius-host-commands",
  "voltius-mcp-contributions",
  // Persists poll intervals only — the statuses it holds stay in memory.
  "voltius-host-ping",
  "voltius-host-mux",
  "voltius-lan-sync",
  "voltius-enrollment",
  "voltius-enrolled-team",
  // Persists nothing (`partialize: () => ({})`); the key is an empty husk.
  "voltius-connection-presence",
];

export type PersistedAccountUiState = Record<string, string>;

export function clearPersistedAccountUiState(storage: PersistedAccountStorage | undefined = globalThis.localStorage): void {
  if (!storage) return;
  for (const key of [...ACCOUNT_SCOPED_STORAGE_KEYS, ...ACCOUNT_SCOPED_RESET_KEYS]) {
    storage.removeItem(key);
  }
}

export function snapshotPersistedAccountUiState(storage: PersistedAccountStorage | undefined = globalThis.localStorage): PersistedAccountUiState {
  const snapshot: PersistedAccountUiState = {};
  if (!storage) return snapshot;
  for (const key of ACCOUNT_SCOPED_STORAGE_KEYS) {
    const value = storage.getItem(key);
    if (value !== null) snapshot[key] = value;
  }
  return snapshot;
}

export function restorePersistedAccountUiState(
  snapshot: PersistedAccountUiState | undefined,
  storage: PersistedAccountStorage | undefined = globalThis.localStorage,
): void {
  if (!storage || !snapshot) return;
  for (const key of ACCOUNT_SCOPED_STORAGE_KEYS) {
    const value = snapshot[key];
    if (value !== undefined) storage.setItem(key, value);
  }
}

/**
 * Where a signed-out account's state waits for it to come back.
 *
 * It stays in localStorage rather than riding along in the account's keychain
 * entry: it is kilobytes (a workspace snapshot, command history, remembered
 * snippet variables) and keychain values are capped — 2560 bytes on Windows —
 * so parking it there failed, silently, and the account came back with no tabs.
 * The same data sits in these very keys while the account is signed in, so
 * holding it under a per-account name adds no exposure it did not already have;
 * signing an account out drops its parked copy with the rest of its session.
 */
const PARKED_PREFIX = "voltius.parked-ui-state.";

const parkedKey = (accountId: string) => `${PARKED_PREFIX}${accountId}`;

export function writeParkedUiState(
  accountId: string,
  state: PersistedAccountUiState,
  storage: PersistedAccountStorage | undefined = globalThis.localStorage,
): void {
  if (!storage) return;
  storage.setItem(parkedKey(accountId), JSON.stringify(state));
}

/** Park what the account is showing now, to be handed back on the way in. */
export function parkAccountUiState(
  accountId: string,
  storage: PersistedAccountStorage | undefined = globalThis.localStorage,
): void {
  if (!storage) return;
  writeParkedUiState(accountId, snapshotPersistedAccountUiState(storage), storage);
}

/** Hand an account its parked state back; the live keys hold it from here. */
export function restoreAccountUiState(
  accountId: string,
  storage: PersistedAccountStorage | undefined = globalThis.localStorage,
): void {
  if (!storage) return;
  const raw = storage.getItem(parkedKey(accountId));
  if (!raw) return;
  try {
    restorePersistedAccountUiState(JSON.parse(raw) as PersistedAccountUiState, storage);
  } catch {
    // Unparseable park: nothing to restore, and dropping it below clears it.
  }
  storage.removeItem(parkedKey(accountId));
}

export function dropAccountUiState(
  accountId: string,
  storage: PersistedAccountStorage | undefined = globalThis.localStorage,
): void {
  storage?.removeItem(parkedKey(accountId));
}
