import { invoke } from "@/lib/invoke";
import { withLeaveLockSuppressed } from "@/services/leaveLockSuppression";
import { requiresTpm } from "@/services/tpmPolicy";

export type SecretState = "none" | "plain" | "sealed";
export type SecretStatus = "ok" | "none" | "cancelled" | "failed" | "invalidated" | "unavailable" | "not-hardware";
export type KeyProtection = "hardware" | "software" | "unknown";
export interface SecretRead { outcome: SecretStatus; value: string | null }
export interface ExportedSecret { kind: "plain" | "sealed"; value: string }

const prompting = <T>(cmd: string, args: Record<string, unknown>, fallback: T) =>
  withLeaveLockSuppressed(() => invoke<T>(cmd, args).catch(() => fallback));

export const secretState = () => invoke<SecretState>("vault_secret_state");
export const sealAvailable = () => invoke<boolean>("vault_secret_seal_available").catch(() => false);
/** Windows only: whether the TPM holds the Hello key. Null elsewhere or when no key exists. */
export const keyProtection = () =>
  invoke<KeyProtection | null>("vault_secret_key_protection").catch(() => null);

/** The device's "Remember master password" choice; the backend refuses plain master-password writes while it is off. */
export const keepsPlainPassword = () => invoke<boolean>("vault_secret_remembers").catch(() => false);
export const setKeepsPlainPassword = (on: boolean) => invoke<void>("vault_secret_set_remembers", { on });

/** `ignoreTpmPolicy` is only for reads that are not a Hello unlock (the user already proved the password). */
export const readSecret = (reason: string, { ignoreTpmPolicy = false }: { ignoreTpmPolicy?: boolean } = {}) =>
  prompting<SecretRead>(
    "vault_secret_get",
    { reason, requireTpm: !ignoreTpmPolicy && requiresTpm() },
    { outcome: "failed", value: null },
  );

/** Never prompts: null unless the secret is stored in plain form. Throws when the keychain does. */
export async function readPlainSecret(): Promise<string | null> {
  if ((await secretState()) !== "plain") return null;
  const r = await invoke<SecretRead>("vault_secret_get", { reason: "" });
  return r.outcome === "ok" ? r.value : null;
}

/** For unlocking the same account: a sealed secret already holds the password the user just proved. */
export async function rememberPassword(value: string): Promise<void> {
  if ((await secretState()) === "sealed") return;
  await invoke("vault_secret_set", { value, reason: "" });
}

export const replacePassword = (value: string, reason: string) =>
  prompting<SecretStatus>("vault_secret_set", { value, reason, requireTpm: requiresTpm() }, "failed");
export const bindSecret = (value: string, reason: string) =>
  prompting<SecretStatus>("vault_secret_bind", { value, reason, requireTpm: requiresTpm() }, "failed");
export const unbindSecret = (reason: string) =>
  prompting<SecretStatus>("vault_secret_unbind", { reason }, "failed");

/** For a new account or sign-in: whatever was stored belongs to another password. */
export const storePassword = (value: string) => invoke<void>("vault_secret_import", { kind: "plain", value });
export const storeDeviceKey = (hexKey: string) => invoke<void>("vault_secret_store_device_key", { value: hexKey });

export const clearSecret = () => invoke<void>("vault_secret_clear");
export const exportSecret = () => invoke<ExportedSecret | null>("vault_secret_export");
export const importSecret = (e: ExportedSecret) => invoke<void>("vault_secret_import", { kind: e.kind, value: e.value });
