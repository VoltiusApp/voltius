import { test, expect, vi, beforeEach, afterEach, describe } from "vitest";
import { FORGET, routeVaultSecret } from "@/test/vaultSecretRoute";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  lockVault: vi.fn(async () => undefined),
  swapAccountProfile: vi.fn(
    async (_args: { parkAs: string | null; restore: string; carry?: Record<string, string> }) => false,
  ),
  dropAccountProfile: vi.fn(async (_accountId: string) => undefined),
  readLocalSecrets: vi.fn(async (_keys: string[]) => ({}) as Record<string, string>),
  push: vi.fn(async (_options?: { signal?: AbortSignal }) => undefined),
  stopRealtimeSync: vi.fn(),
  stopLanSync: vi.fn(async () => undefined),
  startSessionSync: vi.fn(),
  haltSync: vi.fn(),
  resumeSync: vi.fn(),
  isSyncPaused: vi.fn(() => false),
  clearAccountUiState: vi.fn(async () => undefined),
  parkAccountUiState: vi.fn(),
  restoreAccountUiState: vi.fn(),
  writeParkedUiState: vi.fn(),
  dropAccountUiState: vi.fn(),
  reload: vi.fn(),
  store: {} as Record<string, string>,
  /** UTF-16 bytes a single keychain value may hold; 0 for an unbounded one. */
  valueCap: 0,
  readFails: false,
  /** Keychain keys whose read fails while every other one still answers. */
  failKeys: [] as string[],
  failWrites: [] as string[],
  onlyCopies: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("./vault", () => ({
  lockVault: h.lockVault,
  readLocalSecrets: h.readLocalSecrets,
  swapAccountProfile: h.swapAccountProfile,
  dropAccountProfile: h.dropAccountProfile,
  clearAccountUiState: h.clearAccountUiState,
}));
vi.mock("@/services/sync", () => ({
  push: h.push,
  stopRealtimeSync: h.stopRealtimeSync,
  haltSync: h.haltSync,
  resumeSync: h.resumeSync,
  isSyncPaused: h.isSyncPaused,
}));
vi.mock("@/services/lanSync", () => ({ stopLanSync: h.stopLanSync, startSessionSync: h.startSessionSync }));
vi.mock("@/stores/persistedAccountUiState", () => ({
  parkAccountUiState: h.parkAccountUiState,
  restoreAccountUiState: h.restoreAccountUiState,
  writeParkedUiState: h.writeParkedUiState,
  dropAccountUiState: h.dropAccountUiState,
}));

vi.mock("./recoveryKeyState", () => ({ mayBeOnlyCopy: (id: string) => h.onlyCopies.includes(id) }));

import { adoptServerMove, getSavedAccounts, getSwitchTargets, saveCurrentAccount, removeSavedAccount, addAccount, switchToAccount, forgetSavedPlainPasswords, type SavedAccount } from "./savedAccounts";
import { AccountAlreadyActiveError, AccountNotSavedError } from "./accountErrors";
import { usePolicyStore } from "@/stores/policyStore";
import { ACCOUNT_CACHE_KEYS } from "./accountCacheKeys";
import { GLOBAL_PROXY_PASSWORD_KEY } from "./teamVaultSecretKeys";

const INDEX_KEY = "voltius.saved_accounts";
const entryKey = (id: string) => `voltius.saved_account.${id}`;

/**
 * Windows Credential Manager's ceiling: CRED_MAX_CREDENTIAL_BLOB_SIZE, checked
 * after the value is encoded as UTF-16, so 2560 bytes is 1280 ASCII characters.
 * The switcher held every account in one value and blew straight through it.
 */
const WINDOWS_BLOB_CAP = 2560;

/** Values are composed rather than written inline so secret scanners stay quiet. */
const fake = (kind: string, id: string) => [kind, "for", id].join("-");

function cloudAccount(id: string): SavedAccount {
  return {
    account_id: id,
    mode: "server",
    master_password: fake("master", id),
    email: `${id}@x.io`,
    server_url: "https://srv",
    jwt: fake("jwt", id),
    refresh_token: fake("refresh", id),
    wrapped_user_secrets: fake("wrapped", id),
  };
}

const CLOUD_A = cloudAccount("a");
const CLOUD_B = cloudAccount("b");

beforeEach(() => {
  vi.clearAllMocks();
  h.swapAccountProfile.mockResolvedValue(false);
  h.isSyncPaused.mockReturnValue(false);
  h.store = {};
  h.valueCap = 0;
  h.readFails = false;
  h.failKeys = [];
  h.failWrites = [];
  h.invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
    const vs = routeVaultSecret(h.store, cmd, args);
    if (vs.handled) {
      if (h.readFails && cmd !== "vault_secret_clear") throw new Error("Keychain read error");
      return vs.value;
    }
    switch (cmd) {
      case "keychain_get":
        if (h.readFails || h.failKeys.includes(args.key as string)) throw new Error("Keychain read error");
        return h.store[args.key as string] ?? null;
      case "keychain_set": {
        const value = args.value as string;
        if (h.valueCap && value.length * 2 > h.valueCap) throw new Error("Keychain write error: too long");
        if (h.failWrites.includes(args.key as string)) throw new Error("Keychain write error");
        h.store[args.key as string] = value;
        return undefined;
      }
      case "keychain_delete": delete h.store[args.key as string]; return undefined;
      default: throw new Error(`unexpected command ${cmd}`);
    }
  });
  vi.stubGlobal("window", { location: { reload: h.reload } });
  vi.stubGlobal("sessionStorage", { setItem: vi.fn(), getItem: vi.fn(), removeItem: vi.fn() });
});

function activate(account: SavedAccount) {
  for (const [key, value] of Object.entries(account)) h.store[key] = value as string;
}

/** Seed the switcher in its stored shape: an index of ids, one entry each. */
function seed(...accounts: SavedAccount[]) {
  h.store[INDEX_KEY] = JSON.stringify(accounts.map((a) => a.account_id));
  for (const account of accounts) h.store[entryKey(account.account_id)] = JSON.stringify(account);
}

test("saveCurrentAccount snapshots the active session and upserts by account_id", async () => {
  activate(CLOUD_A);
  await saveCurrentAccount();
  expect(await getSavedAccounts()).toEqual([CLOUD_A]);

  h.store.jwt = fake("jwt", "a2");
  await saveCurrentAccount();
  const saved = await getSavedAccounts();
  expect(saved).toHaveLength(1);
  expect(saved[0].jwt).toBe(fake("jwt", "a2"));

  activate(CLOUD_B);
  await saveCurrentAccount();
  expect((await getSavedAccounts()).map((a) => a.account_id)).toEqual(["a", "b"]);
});

test("saveCurrentAccount ignores an incomplete session", async () => {
  activate(CLOUD_A);
  delete h.store.master_password;
  await saveCurrentAccount();
  expect(await getSavedAccounts()).toEqual([]);
});

test("a local account is never saved or listed — switching would wipe its only copy", async () => {
  activate({ ...CLOUD_A, mode: "local-nopassword", email: null, server_url: null, jwt: null, refresh_token: null });
  await saveCurrentAccount();
  expect(await getSavedAccounts()).toEqual([]);

  // Entries written by an install from before the rule are filtered on read.
  seed({ ...CLOUD_A, mode: "local" }, CLOUD_B);
  expect((await getSavedAccounts()).map((a) => a.account_id)).toEqual(["b"]);
});

test("getSavedAccounts survives a corrupt list", async () => {
  h.store[INDEX_KEY] = "{not json";
  expect(await getSavedAccounts()).toEqual([]);
});

test("removeSavedAccount drops the account, its entry and its parked state", async () => {
  seed(CLOUD_A, CLOUD_B);
  await removeSavedAccount("a");
  expect((await getSavedAccounts()).map((a) => a.account_id)).toEqual(["b"]);
  expect(h.store[entryKey("a")]).toBeUndefined();
  expect(h.dropAccountUiState).toHaveBeenCalledWith("a");
});

test("switchToAccount clears every account-scoped key before writing the target's", async () => {
  activate(CLOUD_A);
  // Keys the previous account cached that are not part of the session snapshot.
  h.store.handle = "alice";
  h.store.wrapped_user_secrets = "WRAPPED_A";
  seed(CLOUD_A, CLOUD_B);

  await switchToAccount(CLOUD_B);

  for (const key of ACCOUNT_CACHE_KEYS) {
    if (key in CLOUD_B) continue;
    expect(h.store[key], `${key} leaked into the new account`).toBeUndefined();
  }
  expect(h.store).toMatchObject(CLOUD_B);
  // The saved list itself must survive — it is what makes the switch reversible.
  expect((await getSavedAccounts()).map((a) => a.account_id)).toEqual(["a", "b"]);
});

// #228: the one value the switch did not restore, so the target came back on
// its kek and its team vault keys stopped unwrapping.
test("switchToAccount restores the target's own wrapped secrets", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);

  await switchToAccount(CLOUD_B);

  expect(h.store.wrapped_user_secrets).toBe(fake("wrapped", "b"));
});

test("switchToAccount refuses an account whose server policy disallows", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);
  usePolicyStore.setState({
    machine: { policy: { "server.url": "https://corp.example", "server.allowOther": false }, defaults: {} },
  });
  try {
    await expect(switchToAccount({ ...CLOUD_B, server_url: "https://other.example" })).rejects.toThrow();
  } finally {
    usePolicyStore.setState({ machine: { policy: {}, defaults: {} } });
  }
});

test("a vault key move left half done survives parking the account and switching back", async () => {
  activate({ ...CLOUD_A, wrapped_user_secrets_prior: fake("prior", "a") });
  seed(CLOUD_B);
  await saveCurrentAccount();

  await switchToAccount(CLOUD_B);
  expect(h.store.wrapped_user_secrets_prior).toBeUndefined();
  await switchToAccount((await getSavedAccounts()).find((a) => a.account_id === "a")!);

  expect(h.store.wrapped_user_secrets_prior).toBe(fake("prior", "a"));
});

test("saveCurrentAccount keeps stored values the live session no longer has", async () => {
  activate(CLOUD_A);
  await saveCurrentAccount();

  delete h.store.wrapped_user_secrets;
  await saveCurrentAccount();

  expect((await getSavedAccounts())[0].wrapped_user_secrets).toBe(fake("wrapped", "a"));
});

test("switchToAccount deletes session keys the target leaves empty", async () => {
  activate(CLOUD_A);
  await switchToAccount({ ...CLOUD_B, jwt: null, refresh_token: null });
  expect(h.store.jwt).toBeUndefined();
  expect(h.store.refresh_token).toBeUndefined();
});

test("switchToAccount parks the outgoing UI state and restores the incoming one", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);

  await switchToAccount(CLOUD_B);

  expect(h.parkAccountUiState).toHaveBeenCalledWith("a");
  expect(h.clearAccountUiState).toHaveBeenCalled();
  expect(h.restoreAccountUiState).toHaveBeenCalledWith("b");
});

test("parking the outgoing UI state keeps the rest of its saved entry", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);
  await switchToAccount(CLOUD_B);
  expect((await getSavedAccounts()).find((a) => a.account_id === "a")).toMatchObject(CLOUD_A);
});

test("only an account the switcher already holds gets its UI state parked", async () => {
  activate(CLOUD_A); // signed in, never saved — parking it would strand its state
  await switchToAccount(CLOUD_B);
  expect(h.parkAccountUiState).not.toHaveBeenCalled();
});

test("switchToAccount tears the old session down before reloading", async () => {
  activate(CLOUD_A);
  await switchToAccount(CLOUD_B);
  expect(h.push).toHaveBeenCalled();
  expect(h.stopRealtimeSync).toHaveBeenCalled();
  expect(h.stopLanSync.mock.invocationCallOrder[0]).toBeLessThan(h.swapAccountProfile.mock.invocationCallOrder[0]);
  expect(h.lockVault).toHaveBeenCalled();
  expect(h.swapAccountProfile).toHaveBeenCalledWith({ parkAs: null, restore: "b", carry: {} });
  expect(h.clearAccountUiState).toHaveBeenCalled();
  expect(sessionStorage.setItem).toHaveBeenCalledWith("voltius.replace-sync-on-login", "1");
  expect(h.reload).toHaveBeenCalled();
});

test("switchToAccount carries the device-only proxy password, read before the vault locks, through the swap", async () => {
  activate(CLOUD_A);
  h.readLocalSecrets.mockResolvedValueOnce({ [GLOBAL_PROXY_PASSWORD_KEY]: "proxy-pw" });
  await switchToAccount(CLOUD_B);
  expect(h.readLocalSecrets).toHaveBeenCalledWith([GLOBAL_PROXY_PASSWORD_KEY]);
  expect(h.readLocalSecrets.mock.invocationCallOrder[0]).toBeLessThan(h.swapAccountProfile.mock.invocationCallOrder[0]);
  expect(h.swapAccountProfile).toHaveBeenCalledWith({
    parkAs: null,
    restore: "b",
    carry: { [GLOBAL_PROXY_PASSWORD_KEY]: "proxy-pw" },
  });
});

test("a saved account is parked and the target restored, with realtime sync stopped before the push", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);

  await switchToAccount(CLOUD_B);

  expect(h.stopRealtimeSync.mock.invocationCallOrder[0]).toBeLessThan(h.push.mock.invocationCallOrder[0]);
  expect(h.swapAccountProfile).toHaveBeenCalledWith({ parkAs: "a", restore: "b", carry: {} });
  expect(h.swapAccountProfile.mock.invocationCallOrder[0]).toBeLessThan(h.lockVault.mock.invocationCallOrder[0]);
});

test("a restored profile is left to merge; only an empty one asks for a replacing sync", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);
  h.swapAccountProfile.mockResolvedValueOnce(true);

  await switchToAccount(CLOUD_B);

  expect(sessionStorage.setItem).not.toHaveBeenCalledWith("voltius.replace-sync-on-login", "1");
  expect(h.reload).toHaveBeenCalled();
});

test("a paused device does not push on the way out, and still parks", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);
  h.isSyncPaused.mockReturnValue(true);

  await switchToAccount(CLOUD_B);

  expect(h.push).not.toHaveBeenCalled();
  expect(h.swapAccountProfile).toHaveBeenCalledWith({ parkAs: "a", restore: "b", carry: {} });
});

test("a push that never settles stops holding the switch after five seconds", async () => {
  vi.useFakeTimers();
  try {
    activate(CLOUD_A);
    seed(CLOUD_A, CLOUD_B);
    let signal: AbortSignal | undefined;
    h.push.mockImplementationOnce((options) => {
      signal = options?.signal;
      return new Promise<undefined>(() => {});
    });

    const switching = switchToAccount(CLOUD_B);
    await vi.waitFor(() => expect(h.push).toHaveBeenCalled());
    expect(h.swapAccountProfile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    await switching;

    expect(signal?.aborted).toBe(true);
    expect(h.reload).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("a push that fails at once does not wait out the timer", async () => {
  vi.useFakeTimers();
  try {
    activate(CLOUD_A);
    seed(CLOUD_A, CLOUD_B);
    h.push.mockRejectedValueOnce(new Error("402"));

    await switchToAccount(CLOUD_B);

    expect(h.reload).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("a swap that fails leaves the session as it was", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);
  h.swapAccountProfile.mockRejectedValueOnce(new Error("Failed to switch account data"));

  await expect(switchToAccount(CLOUD_B)).rejects.toThrow("Failed to switch account data");

  expect(h.store.account_id).toBe("a");
  expect(h.store.jwt).toBe(CLOUD_A.jwt);
  expect(h.lockVault).not.toHaveBeenCalled();
  expect(h.resumeSync).toHaveBeenCalled();
  expect(h.startSessionSync).toHaveBeenCalled();
  expect(h.clearAccountUiState).not.toHaveBeenCalled();
  expect(h.reload).not.toHaveBeenCalled();
});

test("an unreadable saved list stops the switch before any data moves", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);
  h.failKeys = [INDEX_KEY];

  await expect(switchToAccount(CLOUD_B)).rejects.toThrow("Saved accounts could not be read");

  expect(h.swapAccountProfile).not.toHaveBeenCalled();
  expect(h.reload).not.toHaveBeenCalled();
});

test("sync is halted after the last push and before the data moves", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);

  await switchToAccount(CLOUD_B);

  expect(h.push.mock.invocationCallOrder[0]).toBeLessThan(h.haltSync.mock.invocationCallOrder[0]);
  expect(h.haltSync.mock.invocationCallOrder[0]).toBeLessThan(h.swapAccountProfile.mock.invocationCallOrder[0]);
});

test("a failure after the data has moved still reloads", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);
  h.valueCap = 4; // every session value past "b" is refused

  await expect(switchToAccount(CLOUD_B)).rejects.toThrow("too long");

  expect(h.swapAccountProfile).toHaveBeenCalled();
  expect(h.reload).toHaveBeenCalled();
});

test("a second switch while one is running does not move the data twice", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);

  await Promise.all([switchToAccount(CLOUD_B), switchToAccount(CLOUD_B)]);

  expect(h.swapAccountProfile).toHaveBeenCalledTimes(1);
  expect(h.reload).toHaveBeenCalledTimes(1);
});

test("a switch that failed can be tried again", async () => {
  activate(CLOUD_A);
  seed(CLOUD_A, CLOUD_B);
  h.swapAccountProfile.mockRejectedValueOnce(new Error("Failed to switch account data"));
  await expect(switchToAccount(CLOUD_B)).rejects.toThrow();

  await switchToAccount(CLOUD_B);

  expect(h.reload).toHaveBeenCalledTimes(1);
});

test("removing a saved account deletes its parked data", async () => {
  seed(CLOUD_A, CLOUD_B);

  await removeSavedAccount("b");

  expect(h.dropAccountProfile).toHaveBeenCalledWith("b");
});

const { mode: _mode, ...SESSION_B } = CLOUD_B;

test("adding an account keeps the current one and switches into the new one", async () => {
  activate(CLOUD_A);
  h.store.handle = "alice";

  await addAccount(SESSION_B);

  expect((await getSavedAccounts()).map((a) => a.account_id)).toEqual(["a", "b"]);
  expect(h.store.account_id).toBe("b");
  expect(h.store.mode).toBe("server");
  expect(h.store.master_password).toBe(CLOUD_B.master_password);
  expect(h.store.handle).toBeUndefined();
  expect(h.parkAccountUiState).toHaveBeenCalledWith("a");
  expect(h.reload).toHaveBeenCalled();
});

// The add is what signs the current account out, so it must not run when the
// switcher could not keep that account: that would be a one-way trip out.
test("adding an account leaves the session alone when the current one cannot be saved", async () => {
  activate(CLOUD_A);
  h.readFails = true;

  await expect(addAccount(SESSION_B)).rejects.toThrow();

  h.readFails = false;
  expect(h.store.account_id).toBe("a");
  expect(h.swapAccountProfile).not.toHaveBeenCalled();
  expect(h.reload).not.toHaveBeenCalled();
});

const pinCorp = () =>
  usePolicyStore.setState({
    machine: { policy: { "server.url": "https://corp.example", "server.allowOther": false }, defaults: {} },
  });
const unpin = () => usePolicyStore.setState({ machine: { policy: {}, defaults: {} } });
const BLOCKED_A = { ...CLOUD_A, server_url: "https://other.example" };
const CORP_B = { ...SESSION_B, server_url: "https://corp.example" };

test("adding the pinned-server account from a blocked one parks the blocked account intact", async () => {
  activate(BLOCKED_A);
  pinCorp();
  try {
    await addAccount(CORP_B);
  } finally {
    unpin();
  }
  expect(h.push).not.toHaveBeenCalled();
  const saved = await getSavedAccounts();
  expect(saved.find((a) => a.account_id === "a")).toMatchObject({
    master_password: BLOCKED_A.master_password,
    jwt: BLOCKED_A.jwt,
    wrapped_user_secrets: BLOCKED_A.wrapped_user_secrets,
  });
  expect(h.parkAccountUiState).toHaveBeenCalledWith("a");
  expect(h.store.account_id).toBe("b");
});

test("a locked blocked account is parked with the password proven in memory", async () => {
  activate(BLOCKED_A);
  delete h.store.master_password;
  pinCorp();
  try {
    await addAccount(CORP_B, "proven-pw");
  } finally {
    unpin();
  }
  const saved = await getSavedAccounts();
  expect(saved.find((a) => a.account_id === "a")?.master_password).toBe("proven-pw");
  expect(h.store.account_id).toBe("b");
  expect(h.store.master_password).toBe(CLOUD_B.master_password);
});

test("a secret already in the keychain is parked over the one held in memory", async () => {
  activate(CLOUD_A);
  await saveCurrentAccount("other-pw");
  expect((await getSavedAccounts())[0].master_password).toBe(CLOUD_A.master_password);
});

test("adding an account refuses when the current server account cannot be snapshotted", async () => {
  activate(CLOUD_A);
  delete h.store.master_password;
  const before = { ...h.store };

  await expect(addAccount(SESSION_B)).rejects.toBeInstanceOf(AccountNotSavedError);

  expect(h.store).toEqual(before);
  expect(h.swapAccountProfile).not.toHaveBeenCalled();
  expect(h.reload).not.toHaveBeenCalled();
});

test("adding the account already signed in says so and changes nothing", async () => {
  activate(CLOUD_A);
  const { mode: _m, ...sessionA } = CLOUD_A;
  const before = { ...h.store };

  await expect(addAccount(sessionA)).rejects.toBeInstanceOf(AccountAlreadyActiveError);

  expect(h.store).toEqual(before);
  expect(h.swapAccountProfile).not.toHaveBeenCalled();
  expect(h.reload).not.toHaveBeenCalled();
});

/**
 * The bug this layout exists for. Real tokens are ~350 characters each, so two
 * accounts in one keychain value ran to ~3.8 KB UTF-16 — past the cap, and the
 * write failed silently, leaving the second account out of the switcher for good.
 */
function realisticAccount(id: string): SavedAccount {
  const token = (kind: string) => `${fake(kind, id)}.${"t".repeat(340)}`;
  return { ...cloudAccount(id), jwt: token("jwt"), refresh_token: token("refresh") };
}

const utf16Bytes = (value: string) => value.length * 2;

test("a second account survives a keychain that caps one value at the Windows blob size", async () => {
  h.valueCap = WINDOWS_BLOB_CAP;

  activate(realisticAccount("a"));
  await saveCurrentAccount();
  activate(realisticAccount("b"));
  await saveCurrentAccount();

  expect((await getSavedAccounts()).map((a) => a.account_id)).toEqual(["a", "b"]);
  for (const [key, value] of Object.entries(h.store)) {
    expect(utf16Bytes(value), `${key} would be refused by the keychain`).toBeLessThanOrEqual(WINDOWS_BLOB_CAP);
  }
});

test("one account's entry leaves room under the Windows cap", async () => {
  activate(realisticAccount("a"));
  await saveCurrentAccount();
  // Headroom for a few more claims in the JWT before the cap bites again.
  expect(utf16Bytes(h.store[entryKey("a")])).toBeLessThan(WINDOWS_BLOB_CAP * 0.8);
});

test("a keychain that cannot be read is never overwritten with an empty switcher", async () => {
  seed(CLOUD_A, CLOUD_B);
  activate(CLOUD_A);
  const before = { ...h.store };
  h.readFails = true;

  await expect(saveCurrentAccount()).rejects.toThrow();

  h.readFails = false;
  expect(h.store).toEqual(before);
  expect((await getSavedAccounts()).map((a) => a.account_id)).toEqual(["a", "b"]);
});

test("a pre-0.29 single-value list migrates to one entry per account", async () => {
  h.store[INDEX_KEY] = JSON.stringify([
    { ...CLOUD_A, ui_state: { "voltius-vaults": "VAULTS_OF_A" } },
    CLOUD_B,
  ]);

  expect(await getSavedAccounts()).toEqual([CLOUD_A, CLOUD_B]);
  expect(JSON.parse(h.store[INDEX_KEY])).toEqual(["a", "b"]);
  expect(JSON.parse(h.store[entryKey("a")])).toEqual(CLOUD_A);
  // The UI state that used to ride along leaves the keychain for localStorage.
  expect(h.writeParkedUiState).toHaveBeenCalledWith("a", { "voltius-vaults": "VAULTS_OF_A" });
});

test("a migration the keychain refuses leaves the old list readable", async () => {
  const legacy = JSON.stringify([CLOUD_A, CLOUD_B]);
  h.store[INDEX_KEY] = legacy;
  h.valueCap = 20;

  expect((await getSavedAccounts()).map((a) => a.account_id)).toEqual(["a", "b"]);
  expect(h.store[INDEX_KEY]).toBe(legacy);
});

test("the signed-in account is not offered as a switch target", async () => {
  seed(CLOUD_A, CLOUD_B);

  const targets = await getSwitchTargets({ account_id: "a", email: CLOUD_A.email, server_url: CLOUD_A.server_url });

  expect(targets.map((a) => a.account_id)).toEqual(["b"]);
});

test("a stale entry for the signed-in account is dropped, not offered", async () => {
  seed({ ...CLOUD_A, account_id: "a-old" }, CLOUD_B);

  const targets = await getSwitchTargets({ account_id: "a", email: CLOUD_A.email, server_url: CLOUD_A.server_url });

  expect(targets.map((a) => a.account_id)).toEqual(["b"]);
  expect(h.store[entryKey("a-old")]).toBeUndefined();
  expect(JSON.parse(h.store[INDEX_KEY])).toEqual(["b"]);
});

test("an account_id the keychain would not give up still hides the signed-in account", async () => {
  seed(CLOUD_A, CLOUD_B);

  const targets = await getSwitchTargets({ account_id: null, email: CLOUD_A.email, server_url: CLOUD_A.server_url });

  expect(targets.map((a) => a.account_id)).toEqual(["b"]);
  // Nothing is deleted on a read that failed — the entry may be the only copy.
  expect(h.store[entryKey("a")]).toBeDefined();
});

test("the same email on another instance is a different account", async () => {
  seed(CLOUD_A, { ...CLOUD_A, account_id: "a-self-hosted", server_url: "https://stackdome.example.tld" });

  const targets = await getSwitchTargets({ account_id: "a", email: CLOUD_A.email, server_url: CLOUD_A.server_url });

  expect(targets.map((a) => a.account_id)).toEqual(["a-self-hosted"]);
});

test("a bound account is saved and restored in its sealed form", async () => {
  h.store = { account_id: "a1", mode: "server", master_password_sealed: "S:pw" };
  await saveCurrentAccount();
  const saved = JSON.parse(h.store[entryKey("a1")]);
  expect(saved.master_password_sealed).toBe("S:pw");
  expect(saved.master_password ?? null).toBeNull();
  h.store = { [INDEX_KEY]: h.store[INDEX_KEY], [entryKey("a1")]: h.store[entryKey("a1")], master_password: "other" };
  await switchToAccount(saved);
  expect(h.store.master_password_sealed).toBe("S:pw");
  expect(h.store.master_password).toBeUndefined();
});

test("binding an already saved account drops its plaintext copy", async () => {
  h.store = { account_id: "a1", mode: "server", master_password: "pw" };
  await saveCurrentAccount();
  delete h.store.master_password;
  h.store.master_password_sealed = "S:pw";
  await saveCurrentAccount();
  const saved = JSON.parse(h.store[entryKey("a1")]);
  expect(saved.master_password).toBeUndefined();
  expect(saved.master_password_sealed).toBe("S:pw");
});

test("switching away clears the outgoing account's secret in either form", async () => {
  h.store = { account_id: "a1", mode: "server", master_password_sealed: "S:pw" };
  await switchToAccount(CLOUD_B);
  expect(h.store.master_password_sealed).toBeUndefined();
  expect(h.store.master_password).toBe(CLOUD_B.master_password);
});

test("saving a sealed account drops its own plain copy and leaves the other accounts' remembered passwords", async () => {
  seed(CLOUD_A, CLOUD_B);
  const { master_password: _pw, ...withoutPassword } = CLOUD_A;
  activate({ ...withoutPassword, master_password_sealed: "S:pw" } as SavedAccount);
  await saveCurrentAccount();
  expect(JSON.parse(h.store[entryKey("a")]).master_password).toBeUndefined();
  expect(JSON.parse(h.store[entryKey("b")]).master_password).toBe(CLOUD_B.master_password);
});

test("a failed entry write still drops the other entries' passwords, then reports it", async () => {
  const CLOUD_C = cloudAccount("c");
  seed(CLOUD_A, CLOUD_B, CLOUD_C);
  h.failWrites = [entryKey("a")];
  await expect(forgetSavedPlainPasswords()).rejects.toThrow("Keychain write error");
  expect(JSON.parse(h.store[entryKey("b")]).master_password).toBeUndefined();
  expect(JSON.parse(h.store[entryKey("c")]).master_password).toBeUndefined();
});

test("an unreadable switcher index is reported, not taken as nothing to forget", async () => {
  seed(CLOUD_A);
  h.failKeys = [INDEX_KEY];
  await expect(forgetSavedPlainPasswords()).rejects.toThrow();
});

test("a bound account's entry stores no empty secret field and fits under the Windows cap", async () => {
  h.valueCap = WINDOWS_BLOB_CAP;
  const blob = "VS1".padEnd(140, "x");
  h.store = { ...Object.fromEntries(Object.entries(cloudAccount("a")).filter(([k]) => k !== "master_password")), master_password_sealed: blob };
  await saveCurrentAccount();
  const raw = h.store[entryKey("a")];
  expect(raw).not.toContain("master_password\":null");
  expect(JSON.parse(raw).master_password_sealed).toBe(blob);
});

describe("with Remember master password off, the switcher keeps no plain copy", () => {
  beforeEach(() => {
    h.store[FORGET] = "1";
  });

  test("the current account is saved without one, so switching back asks for it", async () => {
    const { master_password: _pw, ...withoutPassword } = CLOUD_A;
    activate(withoutPassword as SavedAccount);
    expect(await saveCurrentAccount(CLOUD_A.master_password!)).toBe(true);
    const saved = JSON.parse(h.store[entryKey("a")]);
    expect(saved.jwt).toBe(CLOUD_A.jwt);
    expect(saved.master_password).toBeUndefined();
  });

  test("an added account and the switch into it leave no plain password in the keychain", async () => {
    const { master_password: _pw, ...withoutPassword } = CLOUD_A;
    activate(withoutPassword as SavedAccount);
    await addAccount(SESSION_B);
    expect(h.store.account_id).toBe("b");
    expect(Object.values(h.store).some((v) => String(v).includes(CLOUD_B.master_password!))).toBe(false);
    expect(Object.values(h.store).some((v) => String(v).includes(CLOUD_A.master_password!))).toBe(false);
  });

  test("an entry saved before the option went off is switched into without its password", async () => {
    seed(CLOUD_B);
    await switchToAccount(CLOUD_B);
    expect(h.store.account_id).toBe("b");
    expect(h.store.master_password).toBeUndefined();
  });

  test("a sealed copy is still saved and restored", async () => {
    h.store = { account_id: "a1", mode: "server", master_password_sealed: "S:pw" };
    await saveCurrentAccount();
    const saved = JSON.parse(h.store[entryKey("a1")]);
    expect(saved.master_password_sealed).toBe("S:pw");
    await switchToAccount(saved);
    expect(h.store.master_password_sealed).toBe("S:pw");
  });
});

test("turning remembering off drops every saved account's plain password, the current one's too", async () => {
  seed(CLOUD_A, CLOUD_B);
  h.store.account_id = "a";
  await forgetSavedPlainPasswords();
  expect(JSON.parse(h.store[entryKey("a")]).master_password).toBeUndefined();
  expect(JSON.parse(h.store[entryKey("b")]).master_password).toBeUndefined();
  expect(JSON.parse(h.store[entryKey("b")]).jwt).toBe(CLOUD_B.jwt);
});

test("another account's recovery key that nobody saved survives, the current one's plain copy does not", async () => {
  seed(CLOUD_A, CLOUD_B);
  h.store.account_id = "a";
  h.onlyCopies = ["a", "b"];
  await forgetSavedPlainPasswords();
  expect(JSON.parse(h.store[entryKey("a")]).master_password).toBeUndefined();
  expect(JSON.parse(h.store[entryKey("b")]).master_password).toBe(CLOUD_B.master_password);
});

describe("adoptServerMove", () => {
  const OLD = "https://api.acme.com";
  const NEW = "https://voltius.acme.com";
  const moved = (policy: Record<string, unknown> = { "server.url": NEW }, defaults: Record<string, unknown> = {}) =>
    usePolicyStore.setState({ machine: { policy: { "server.previousUrls": [OLD], ...policy }, defaults } });
  afterEach(unpin);

  test("moves the active and saved accounts on a previous url to the locked one", async () => {
    activate({ ...CLOUD_A, server_url: `${OLD}/` });
    seed({ ...CLOUD_A, server_url: OLD }, { ...CLOUD_B, server_url: "https://other.example" });
    moved();
    await adoptServerMove();
    expect(h.store.server_url).toBe(NEW);
    expect(h.store.jwt).toBe(CLOUD_A.jwt);
    expect(await getSavedAccounts()).toEqual([
      { ...CLOUD_A, server_url: NEW },
      { ...CLOUD_B, server_url: "https://other.example" },
    ]);
  });

  test("does nothing without a locked server.url", async () => {
    activate({ ...CLOUD_A, server_url: OLD });
    seed({ ...CLOUD_B, server_url: OLD });
    moved({}, { "server.url": NEW });
    await adoptServerMove();
    expect(h.store.server_url).toBe(OLD);
    expect((await getSavedAccounts())[0].server_url).toBe(OLD);
  });

  test("survives an unreadable keychain", async () => {
    moved();
    h.readFails = true;
    await expect(adoptServerMove()).resolves.toBeUndefined();
  });
});
