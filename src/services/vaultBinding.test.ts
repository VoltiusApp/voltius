import { test, expect, vi, beforeEach } from "vitest";
import { FORGET, routeVaultSecret } from "@/test/vaultSecretRoute";
import type { SecretRead } from "./vaultSecret";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  store: {} as Record<string, string | null>,
  sealAvailable: true,
  bindResult: "ok",
  openResult: "ok",
  readResult: null as SecretRead | null,
  verify: vi.fn(async () => "ok"),
  systemAuthAvailable: true,
  systemAuthUnlock: true,
  forgetSaved: vi.fn(async () => undefined),
  requireTpm: false,
  platform: "windows",
  protection: null as string | null,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@/services/account", () => ({
  openWithStoredSecret: vi.fn(async () => h.openResult),
  getAccountMode: vi.fn(async () => h.store.mode ?? null),
  isCurrentMasterPassword: vi.fn(async (p: string) => p === "pw"),
}));
vi.mock("@/services/appLock", () => ({
  systemAuthVerify: h.verify,
  systemAuthAvailable: async () => h.systemAuthAvailable,
}));
vi.mock("@/utils/platform", () => ({ getPlatform: async () => h.platform }));
vi.mock("@/services/tpmPolicy", async (orig) => ({
  ...(await orig<typeof import("@/services/tpmPolicy")>()),
  requiresTpm: () => h.requireTpm,
}));
vi.mock("@/services/savedAccounts", () => ({ forgetSavedPlainPasswords: h.forgetSaved }));
vi.mock("@/stores/securityStore", () => ({
  useSecurityStore: { getState: () => ({ systemAuthUnlock: h.systemAuthUnlock }) },
}));

import { openWithStoredSecret } from "@/services/account";

import {
  bindNow, bindingStatus, canReadPasswordWithSystemAuth, disableBinding, disableWithPassword, enableBinding,
  readPasswordWithSystemAuth, rebindAfterPassword, unlockWithSystemAuth, verifyForLockScreen,
} from "./vaultBinding";

beforeEach(() => {
  h.store = { mode: "local" };
  h.sealAvailable = true;
  h.bindResult = "ok";
  h.openResult = "ok";
  h.readResult = null;
  h.requireTpm = false;
  h.platform = "windows";
  h.protection = null;
  vi.mocked(openWithStoredSecret).mockClear();
  h.systemAuthUnlock = true;
  h.systemAuthAvailable = true;
  h.verify.mockReset();
  h.verify.mockResolvedValue("ok");
  h.forgetSaved.mockClear();
  h.invoke.mockReset();
  h.invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "vault_secret_seal_available") return h.sealAvailable;
    if (cmd === "vault_secret_key_protection") return h.protection;
    if (cmd === "vault_secret_bind" && h.bindResult !== "ok") return h.bindResult;
    if (cmd === "vault_secret_get" && h.store.master_password_sealed && h.readResult) {
      return h.readResult;
    }
    return routeVaultSecret(h.store, cmd, args).value;
  });
});

test("a plain secret binds through the unlock prompt instead of a presence check", async () => {
  h.store.master_password = "pw";
  expect(await unlockWithSystemAuth("r")).toBe("ok");
  expect(h.verify).not.toHaveBeenCalled();
  expect(h.store.master_password_sealed).toBe("S:pw");
  expect(h.store.master_password).toBeUndefined();
});

test("a device that cannot seal keeps the presence check", async () => {
  h.sealAvailable = false;
  h.store.master_password = "pw";
  expect(await unlockWithSystemAuth("r")).toBe("ok");
  expect(h.verify).toHaveBeenCalled();
  expect(h.store.master_password).toBe("pw");
});

test("a no-password account is never bound", async () => {
  h.store.mode = "local-nopassword";
  h.store.master_password = "a".repeat(64);
  await unlockWithSystemAuth("r");
  expect(h.store.master_password_sealed).toBeUndefined();
});

test("a cancelled bind leaves the account unbound and locked", async () => {
  h.store.master_password = "pw";
  h.bindResult = "cancelled";
  expect(await unlockWithSystemAuth("r")).toBe("cancelled");
  expect(h.store.master_password).toBe("pw");
});

test("a sealed secret unlocks after the prompt", async () => {
  h.store.master_password_sealed = "S:pw";
  expect(await unlockWithSystemAuth("r")).toBe("ok");
  expect(h.store.master_password_sealed).toBe("S:pw");
});

// The emulator refuses plain writes with Remember off, so also check the attempted IPC calls.
// These password-vault cases must not write secrets at all. For local-nopassword cases,
// also assert that vault_secret_store_device_key is not called before reusing this helper.
function expectNoSecretWrites() {
  expect(h.invoke).not.toHaveBeenCalledWith("vault_secret_import", expect.objectContaining({ kind: "plain" }));
  expect(h.invoke).not.toHaveBeenCalledWith("vault_secret_set", expect.anything());
}

test.each([
  ["cancelled", "cancelled"],
  ["failed", "failed"],
  ["unavailable", "unavailable"],
  ["none", "declined"],
  ["ok", "declined"],
] as const)(
  "a sealed read returning %s with no value reports %s without opening or storing a plain copy",
  async (outcome, expected) => {
    h.store[FORGET] = "1";
    h.store.master_password_sealed = "S:pw";
    h.readResult = { outcome, value: null };
    expect(await unlockWithSystemAuth("r")).toBe(expected);
    expect(openWithStoredSecret).not.toHaveBeenCalled();
    expect(h.verify).not.toHaveBeenCalled();
    expect(h.store.master_password_sealed).toBe("S:pw");
    expect(h.store.master_password).toBeUndefined();
    expectNoSecretWrites();
  },
);

test("stale blob is dropped and reported as invalidated", async () => {
  h.store.master_password_sealed = "S:old";
  h.openResult = "wrong-key";
  expect(await unlockWithSystemAuth("r")).toBe("invalidated");
  expect(h.store.master_password_sealed).toBeUndefined();
});

test("unseal with the toggle off restores the plain entry", async () => {
  h.systemAuthUnlock = false;
  h.store.master_password_sealed = "S:pw";
  expect(await unlockWithSystemAuth("r")).toBe("ok");
  expect(h.store.master_password).toBe("pw");
  expect(h.store.master_password_sealed).toBeUndefined();
});

test("the lock screen migrates an unbound device with one prompt", async () => {
  h.store.master_password = "pw";
  expect(await verifyForLockScreen("r")).toBe("ok");
  expect(h.verify).not.toHaveBeenCalled();
  expect(h.store.master_password_sealed).toBe("S:pw");
});

test("the lock screen of a bound device uses the presence check", async () => {
  h.store.master_password_sealed = "S:pw";
  expect(await verifyForLockScreen("r")).toBe("ok");
  expect(h.verify).toHaveBeenCalled();
});

test("rebind after a password unlock seals when the toggle is on", async () => {
  h.store.master_password = "pw";
  await rebindAfterPassword("pw", "r");
  expect(h.store.master_password_sealed).toBe("S:pw");
});

test("a password unlock can rebind a device with remembering off and no stored secret", async () => {
  h.store[FORGET] = "1";
  await rebindAfterPassword("pw", "r");
  expect(await bindingStatus("local")).toBe("bound");
  expect(h.store.master_password_sealed).toBe("S:pw");
  expect(h.store.master_password).toBeUndefined();
  expect(await unlockWithSystemAuth("r")).toBe("ok");
  expect(h.store.master_password).toBeUndefined();
  expectNoSecretWrites();
});

test("a cancelled rebind with remembering off leaves no stored secret", async () => {
  h.store[FORGET] = "1";
  h.bindResult = "cancelled";
  await rebindAfterPassword("pw", "r");
  expect(await bindingStatus("local")).toBe("unbound");
  expect(h.store.master_password_sealed).toBeUndefined();
  expect(h.store.master_password).toBeUndefined();
  expectNoSecretWrites();
});

test("rebind after a password unlock does nothing with the toggle off", async () => {
  h.systemAuthUnlock = false;
  h.store.master_password = "pw";
  await rebindAfterPassword("pw", "r");
  expect(h.store.master_password_sealed).toBeUndefined();
});

test("enabling checks the password before sealing", async () => {
  h.store.master_password = "pw";
  expect(await enableBinding("nope", "r")).toBe("wrong-password");
  expect(h.store.master_password_sealed).toBeUndefined();
  expect(await enableBinding("pw", "r")).toBe("ok");
  expect(h.store.master_password_sealed).toBe("S:pw");
});

test("disabling restores the plain entry", async () => {
  h.store.master_password_sealed = "S:pw";
  expect(await disableBinding("r")).toBe("ok");
  expect(h.store.master_password).toBe("pw");
});

test("disabling with the password works when the prompt cannot", async () => {
  h.store.master_password_sealed = "S:pw";
  expect(await disableWithPassword("nope")).toBe(false);
  expect(h.store.master_password_sealed).toBe("S:pw");
  expect(await disableWithPassword("pw")).toBe(true);
  expect(h.store.master_password).toBe("pw");
  expect(h.store.master_password_sealed).toBeUndefined();
});

test("bind now seals the plain secret without asking for the password", async () => {
  h.store.master_password = "pw";
  expect(await bindNow("r")).toBe("ok");
  expect(h.store.master_password_sealed).toBe("S:pw");
});

test("status names the protection level", async () => {
  h.store.master_password_sealed = "S:pw";
  expect(await bindingStatus("local")).toBe("bound");
  delete h.store.master_password_sealed;
  h.store.master_password = "pw";
  expect(await bindingStatus("local")).toBe("unbound");
  h.sealAvailable = false;
  expect(await bindingStatus("local")).toBe("os-login");
  h.sealAvailable = true;
  expect(await bindingStatus("local-nopassword")).toBe("no-password");
});

test("an unlock that fails for another reason keeps the sealed secret", async () => {
  h.store.master_password_sealed = "S:pw";
  h.openResult = "declined";
  expect(await unlockWithSystemAuth("r")).toBe("failed");
  expect(h.store.master_password_sealed).toBe("S:pw");
});

test("binding drops the plaintext copies every saved account holds", async () => {
  h.store.master_password = "pw";
  expect(await enableBinding("pw", "r")).toBe("ok");
  expect(h.forgetSaved).toHaveBeenCalled();
});

test("a bind whose switcher cleanup fails is undone, so the device never reads as bound", async () => {
  h.store.master_password = "pw";
  h.forgetSaved.mockRejectedValueOnce(new Error("Keychain write error"));
  expect(await enableBinding("pw", "r")).toBe("failed");
  expect(h.store.master_password_sealed).toBeUndefined();
  expect(h.store.master_password).toBe("pw");
  expect(await bindingStatus("local")).toBe("unbound");
});

test("an unlock whose switcher cleanup fails still opens the vault, unbound, and the next one binds", async () => {
  h.store.master_password = "pw";
  h.forgetSaved.mockRejectedValueOnce(new Error("Keychain write error"));
  expect(await unlockWithSystemAuth("r")).toBe("ok");
  expect(await bindingStatus("local")).toBe("unbound");
  expect(await unlockWithSystemAuth("r")).toBe("ok");
  expect(h.forgetSaved).toHaveBeenCalledTimes(2);
  expect(await bindingStatus("local")).toBe("bound");
});

test("the lock screen passes when only the switcher cleanup fails", async () => {
  h.store.master_password = "pw";
  h.forgetSaved.mockRejectedValueOnce(new Error("Keychain write error"));
  expect(await verifyForLockScreen("r")).toBe("ok");
  expect(h.verify).not.toHaveBeenCalled();
  expect(await bindingStatus("local")).toBe("unbound");
});

test("bind now reports a failed switcher cleanup", async () => {
  h.store.master_password = "pw";
  h.forgetSaved.mockRejectedValueOnce(new Error("Keychain write error"));
  expect(await bindNow("r")).toBe("failed");
});

test("with Remember master password off, an undone bind leaves no plain copy", async () => {
  h.store[FORGET] = "1";
  h.forgetSaved.mockRejectedValueOnce(new Error("Keychain write error"));
  expect(await enableBinding("pw", "r")).toBe("failed");
  expect(h.store.master_password).toBeUndefined();
  expect(h.store.master_password_sealed).toBeUndefined();
});

test("a cancelled bind leaves other saved accounts alone", async () => {
  h.store.master_password = "pw";
  h.bindResult = "cancelled";
  await bindNow("r");
  expect(h.forgetSaved).not.toHaveBeenCalled();
});

test("reading the password of a plain secret asks for the presence check first", async () => {
  h.store.master_password = "pw";
  expect(await readPasswordWithSystemAuth("r")).toEqual({ outcome: "ok", password: "pw" });
  expect(h.verify).toHaveBeenCalledWith("r");
});

test("a declined presence check gives no password", async () => {
  h.store.master_password = "pw";
  h.verify.mockResolvedValue("cancelled");
  expect(await readPasswordWithSystemAuth("r")).toEqual({ outcome: "cancelled", password: null });
});

test("reading a sealed secret relies on its own prompt", async () => {
  h.store.master_password_sealed = "S:pw";
  expect(await readPasswordWithSystemAuth("r")).toEqual({ outcome: "ok", password: "pw" });
  expect(h.verify).not.toHaveBeenCalled();
});

test("no stored secret gives no password and no prompt", async () => {
  expect(await readPasswordWithSystemAuth("r")).toEqual({ outcome: "declined", password: null });
  expect(h.verify).not.toHaveBeenCalled();
});

test("the password is readable only behind a prompt the device can show", async () => {
  expect(await canReadPasswordWithSystemAuth()).toBe(false);
  h.store.master_password = "pw";
  expect(await canReadPasswordWithSystemAuth()).toBe(true);
  h.systemAuthAvailable = false;
  expect(await canReadPasswordWithSystemAuth()).toBe(false);
  h.store.master_password_sealed = "S:pw";
  expect(await canReadPasswordWithSystemAuth()).toBe(true);
});

test("a server-blocked open is reported, not folded into declined or failed", async () => {
  h.store.master_password = "pw";
  h.openResult = "server-blocked";
  expect(await unlockWithSystemAuth("r")).toBe("server-blocked");
  h.store = { mode: "local", master_password_sealed: "S:pw" };
  expect(await unlockWithSystemAuth("r")).toBe("server-blocked");
});

test("with Remember master password off, disabling drops the sealed copy without an unseal prompt", async () => {
  h.store[FORGET] = "1";
  h.store.master_password_sealed = "S:pw";
  expect(await disableBinding("r")).toBe("ok");
  expect(h.invoke).not.toHaveBeenCalledWith("vault_secret_unbind", expect.anything());
  expect(h.store.master_password_sealed).toBeUndefined();
  expect(h.store.master_password).toBeUndefined();
});

test("with Remember master password off, unsealing to open the vault leaves no plain copy", async () => {
  h.store[FORGET] = "1";
  h.systemAuthUnlock = false;
  h.store.master_password_sealed = "S:pw";
  expect(await unlockWithSystemAuth("r")).toBe("ok");
  expect(h.store.master_password).toBeUndefined();
});

test("with Remember master password off, disabling with the password stores nothing", async () => {
  h.store[FORGET] = "1";
  h.store.master_password_sealed = "S:pw";
  expect(await disableWithPassword("pw")).toBe(true);
  expect(h.store.master_password).toBeUndefined();
});

test("under the TPM policy a plain secret is not read behind a presence check", async () => {
  h.requireTpm = true;
  h.store.master_password = "pw";
  expect(await readPasswordWithSystemAuth("r")).toEqual({ outcome: "not-hardware", password: null });
  expect(h.verify).not.toHaveBeenCalled();
});

test("under the TPM policy a sealed read refused by the backend reports not-hardware and keeps the blob", async () => {
  h.requireTpm = true;
  h.store.master_password_sealed = "S:pw";
  h.readResult = { outcome: "not-hardware", value: null };
  expect(await readPasswordWithSystemAuth("r")).toEqual({ outcome: "not-hardware", password: null });
  expect(await unlockWithSystemAuth("r")).toBe("not-hardware");
  expect(openWithStoredSecret).not.toHaveBeenCalled();
  expect(h.store.master_password_sealed).toBe("S:pw");
});

test("under the TPM policy a refused bind leaves the vault locked and the plain secret alone", async () => {
  h.requireTpm = true;
  h.store.master_password = "pw";
  h.bindResult = "not-hardware";
  expect(await unlockWithSystemAuth("r")).toBe("not-hardware");
  expect(openWithStoredSecret).not.toHaveBeenCalled();
  expect(h.verify).not.toHaveBeenCalled();
  expect(h.store.master_password).toBe("pw");
  expect(h.store.master_password_sealed).toBeUndefined();
  expect(h.invoke).not.toHaveBeenCalledWith("vault_secret_clear", expect.anything());
  expect(h.invoke).not.toHaveBeenCalledWith("vault_secret_clear");
  expect(h.forgetSaved).not.toHaveBeenCalled();
});

test("under the TPM policy the screen lock falls back to the presence check when the bind is refused", async () => {
  h.requireTpm = true;
  h.store.master_password = "pw";
  h.bindResult = "not-hardware";
  h.verify.mockResolvedValue("cancelled");
  expect(await verifyForLockScreen("r")).toBe("cancelled");
  expect(h.verify).toHaveBeenCalledWith("r");
  expect(h.store.master_password).toBe("pw");
});

test("bind now and enabling report a refused bind as not-hardware", async () => {
  h.requireTpm = true;
  h.store.master_password = "pw";
  h.bindResult = "not-hardware";
  expect(await bindNow("r")).toBe("not-hardware");
  expect(await enableBinding("pw", "r")).toBe("not-hardware");
  expect(h.store.master_password).toBe("pw");
  expect(h.forgetSaved).not.toHaveBeenCalled();
});

test("under the TPM policy only a sealed secret counts as readable", async () => {
  h.store.master_password = "pw";
  expect(await canReadPasswordWithSystemAuth()).toBe(true);
  h.requireTpm = true;
  expect(await canReadPasswordWithSystemAuth()).toBe(false);
  h.store.master_password_sealed = "S:pw";
  expect(await canReadPasswordWithSystemAuth()).toBe(true);
});

test("Hello calls carry the TPM policy, the plain read does not", async () => {
  h.requireTpm = true;
  h.store.master_password = "pw";
  expect(await bindNow("r")).toBe("ok");
  expect(h.invoke).toHaveBeenCalledWith("vault_secret_bind", { value: "pw", reason: "r", requireTpm: true });
  expect(h.invoke).toHaveBeenCalledWith("vault_secret_get", { reason: "" });
  expect(await readPasswordWithSystemAuth("r2")).toEqual({ outcome: "ok", password: "pw" });
  expect(h.invoke).toHaveBeenCalledWith("vault_secret_get", { reason: "r2", requireTpm: true });
});

test("off the TPM policy the Hello calls send requireTpm false", async () => {
  h.store.master_password = "pw";
  await bindNow("r");
  expect(h.invoke).toHaveBeenCalledWith("vault_secret_bind", { value: "pw", reason: "r", requireTpm: false });
});

test("off Windows the TPM policy leaves the presence check alone", async () => {
  h.requireTpm = true;
  h.platform = "macos";
  h.store.master_password = "pw";
  expect(await canReadPasswordWithSystemAuth()).toBe(true);
  expect(await readPasswordWithSystemAuth("r")).toEqual({ outcome: "ok", password: "pw" });
  expect(h.verify).toHaveBeenCalledWith("r");
});

test("an unknown platform is held to the TPM policy", async () => {
  h.requireTpm = true;
  h.platform = "unknown";
  h.store.master_password = "pw";
  expect(await readPasswordWithSystemAuth("r")).toEqual({ outcome: "not-hardware", password: null });
});

test.each(["software", "unknown"])("a %s Hello key is refused before any bind prompt", async (protection) => {
  h.requireTpm = true;
  h.protection = protection;
  h.store.master_password = "pw";
  expect(await bindNow("r")).toBe("not-hardware");
  expect(await enableBinding("pw", "r")).toBe("not-hardware");
  expect(await unlockWithSystemAuth("r")).toBe("not-hardware");
  expect(await verifyForLockScreen("r")).toBe("ok");
  await rebindAfterPassword("pw", "r");
  expect(h.invoke).not.toHaveBeenCalledWith("vault_secret_bind", expect.anything());
  expect(h.verify).toHaveBeenCalledTimes(1);
  expect(h.store.master_password).toBe("pw");
});

test("with no Hello key yet the bind is still attempted under the policy", async () => {
  h.requireTpm = true;
  h.store.master_password = "pw";
  expect(await bindNow("r")).toBe("ok");
  expect(h.invoke).toHaveBeenCalledWith("vault_secret_bind", expect.objectContaining({ requireTpm: true }));
});

test("a software key is not pre-checked off the policy or off Windows", async () => {
  h.protection = "software";
  h.store.master_password = "pw";
  expect(await bindNow("r")).toBe("ok");
  h.store = { mode: "local", master_password: "pw" };
  h.requireTpm = true;
  h.platform = "macos";
  expect(await bindNow("r")).toBe("ok");
});

test("a sealed secret is not readable under the policy when the key is software or unchecked", async () => {
  h.store.master_password_sealed = "S:pw";
  h.requireTpm = true;
  h.protection = "software";
  expect(await canReadPasswordWithSystemAuth()).toBe(false);
  h.protection = "unknown";
  expect(await canReadPasswordWithSystemAuth()).toBe(false);
  h.protection = "hardware";
  expect(await canReadPasswordWithSystemAuth()).toBe(true);
  h.protection = null;
  expect(await canReadPasswordWithSystemAuth()).toBe(true);
  h.protection = "software";
  h.platform = "macos";
  expect(await canReadPasswordWithSystemAuth()).toBe(true);
});
