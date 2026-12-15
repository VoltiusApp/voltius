import { test, expect, vi, beforeEach } from "vitest";
import { routeVaultSecret } from "@/test/vaultSecretRoute";

const h = vi.hoisted(() => ({ invoke: vi.fn(), store: {} as Record<string, string | null>, requireTpm: false }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@/services/tpmPolicy", () => ({ requiresTpm: () => h.requireTpm }));

import { keepsPlainPassword, readPlainSecret, rememberPassword, replacePassword, storeDeviceKey } from "./vaultSecret";
import { isLeaveLockSuppressed } from "./leaveLockSuppression";

beforeEach(() => {
  h.store = {};
  h.requireTpm = false;
  h.invoke.mockReset();
  h.invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => routeVaultSecret(h.store, cmd, args).value);
});

test("rememberPassword writes plain when unbound", async () => {
  await rememberPassword("pw");
  expect(h.store.master_password).toBe("pw");
});

test("rememberPassword leaves a sealed secret alone", async () => {
  h.store.master_password_sealed = "S:old";
  await rememberPassword("pw");
  expect(h.invoke).not.toHaveBeenCalledWith("vault_secret_set", expect.anything());
  expect(h.store.master_password_sealed).toBe("S:old");
});

test("readPlainSecret never reads a sealed secret", async () => {
  h.store.master_password_sealed = "S:pw";
  expect(await readPlainSecret()).toBeNull();
  expect(h.invoke).not.toHaveBeenCalledWith("vault_secret_get", expect.anything());
});

test("prompting calls hold the leave-lock suppression", async () => {
  let held = false;
  h.invoke.mockImplementation(async () => { held = isLeaveLockSuppressed(); return "ok"; });
  await replacePassword("pw", "r");
  expect(held).toBe(true);
});

test("keepsPlainPassword fails closed when the backend cannot answer", async () => {
  expect(await keepsPlainPassword()).toBe(true);
  h.invoke.mockRejectedValue(new Error("keychain locked"));
  expect(await keepsPlainPassword()).toBe(false);
});

test("a no-password account's key goes through the command that ignores the remember choice", async () => {
  h.store.master_password_forget = "1";
  await storeDeviceKey("ab".repeat(32));
  expect(h.invoke).toHaveBeenCalledWith("vault_secret_store_device_key", { value: "ab".repeat(32) });
  expect(h.store.master_password).toBe("ab".repeat(32));
});

test("replacePassword carries the TPM policy", async () => {
  h.requireTpm = true;
  h.store.master_password_sealed = "S:old";
  await replacePassword("pw", "r");
  expect(h.invoke).toHaveBeenCalledWith("vault_secret_set", { value: "pw", reason: "r", requireTpm: true });
});

test("readPlainSecret and rememberPassword never send the TPM flag", async () => {
  h.requireTpm = true;
  h.store.master_password = "pw";
  expect(await readPlainSecret()).toBe("pw");
  await rememberPassword("pw2");
  expect(h.invoke).toHaveBeenCalledWith("vault_secret_get", { reason: "" });
  expect(h.invoke).toHaveBeenCalledWith("vault_secret_set", { value: "pw2", reason: "" });
});
