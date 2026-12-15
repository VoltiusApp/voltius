import { getAccountMode, isCurrentMasterPassword, openWithStoredSecret } from "@/services/account";
import { systemAuthAvailable, systemAuthVerify } from "@/services/appLock";
import { useSecurityStore } from "@/stores/securityStore";
import { canLockVault } from "@/utils/accountMode";
import { getPlatform } from "@/utils/platform";
import { forgetSavedPlainPasswords } from "@/services/savedAccounts";
import { requiresTpm } from "@/services/tpmPolicy";
import {
  bindSecret, clearSecret, importSecret, keepsPlainPassword, keyProtection, readPlainSecret, readSecret, sealAvailable, secretState,
  unbindSecret,
} from "@/services/vaultSecret";

export type UnlockOutcome =
  | "ok" | "declined" | "cancelled" | "failed" | "invalidated" | "unavailable" | "server-blocked" | "not-hardware";

export async function isBindable(mode: string | null): Promise<boolean> {
  return canLockVault(mode) && (await sealAvailable());
}

async function wantsBinding(): Promise<boolean> {
  return useSecurityStore.getState().systemAuthUnlock && isBindable(await getAccountMode().catch(() => null));
}

async function open(password: string): Promise<UnlockOutcome | "wrong-key"> {
  const outcome = await openWithStoredSecret(password);
  if (outcome === "ok" || outcome === "wrong-key" || outcome === "server-blocked") return outcome;
  return "declined";
}

async function unlocked(password: string): Promise<UnlockOutcome> {
  const opened = await open(password);
  return opened === "ok" || opened === "server-blocked" ? opened : "declined";
}

/** The policy covers Windows Hello only; an unknown platform is held to it. */
async function tpmPolicyApplies(): Promise<boolean> {
  return requiresTpm() && ["windows", "unknown"].includes(await getPlatform());
}

/** "undone": the prompt passed but the switcher cleanup failed, so the seal was rolled back. */
type BindOutcome = UnlockOutcome | "undone";
const reported = (s: BindOutcome): UnlockOutcome => (s === "undone" ? "failed" : s);
const promptPassed = (s: BindOutcome) => s === "ok" || s === "undone";

/** Once this device holds a sealed secret, plaintext copies in the switcher defeat it. */
async function bind(password: string, reason: string): Promise<BindOutcome> {
  // A key already known not to be TPM-backed would only cost a prompt the backend then refuses.
  if ((await tpmPolicyApplies()) && ["software", "unknown"].includes((await keyProtection()) ?? "")) {
    return "not-hardware";
  }
  const status = (await bindSecret(password, reason)) as UnlockOutcome;
  if (status !== "ok") return status;
  if (await forgetSavedPlainPasswords().then(() => true, () => false)) return "ok";
  // Undo the seal so the device never reads as bound while a switcher entry still holds the password.
  await importSecret({ kind: "plain", value: password }).catch(() => clearSecret()).catch(() => {});
  return "undone";
}

/** Seals the plain secret; null when there is none or the device can't seal. */
async function bindPlain(reason: string): Promise<{ status: BindOutcome; password: string } | null> {
  const password = await readPlainSecret().catch(() => null);
  if (!password) return null;
  const status = await bind(password, reason);
  return status === "unavailable" ? null : { status, password };
}

export async function canReadPasswordWithSystemAuth(): Promise<boolean> {
  const state = await secretState().catch(() => "none" as const);
  if (state === "sealed") {
    return !((await tpmPolicyApplies()) && ["software", "unknown"].includes((await keyProtection()) ?? ""));
  }
  return state === "plain" && !(await tpmPolicyApplies()) && (await systemAuthAvailable());
}

/** The stored master password, given only once the OS confirms the user. */
export async function readPasswordWithSystemAuth(
  reason: string,
): Promise<{ outcome: UnlockOutcome; password: string | null }> {
  const refused = (outcome: UnlockOutcome) => ({ outcome, password: null });
  const state = await secretState().catch(() => "none" as const);
  if (state === "none") return refused("declined");
  if (state === "sealed") {
    const read = await readSecret(reason);
    if (read.outcome === "ok" && read.value) return { outcome: "ok", password: read.value };
    return refused(read.outcome === "none" || read.outcome === "ok" ? "declined" : read.outcome);
  }
  if (await tpmPolicyApplies()) return refused("not-hardware");
  const verified = await systemAuthVerify(reason);
  if (verified !== "ok") return refused(verified);
  const password = await readPlainSecret().catch(() => null);
  return password ? { outcome: "ok", password } : refused("declined");
}

export async function unlockWithSystemAuth(reason: string): Promise<UnlockOutcome> {
  const state = await secretState().catch(() => "none" as const);
  if (state === "plain" && (await wantsBinding())) {
    const bound = await bindPlain(reason);
    if (bound && bound.status !== "not-hardware") {
      return promptPassed(bound.status) ? unlocked(bound.password) : reported(bound.status);
    }
  }
  const { outcome, password } = await readPasswordWithSystemAuth(reason);
  if (!password) return outcome;
  if (state !== "sealed") return unlocked(password);
  const opened = await open(password);
  if (opened === "wrong-key") {
    // The blob holds a password this account no longer has (changed on another device).
    await clearSecret().catch(() => {});
    return "invalidated";
  }
  if (opened === "server-blocked") return opened;
  if (opened !== "ok") return "failed";
  if (!(await wantsBinding())) await importSecret({ kind: "plain", value: password }).catch(() => {});
  return "ok";
}

export async function verifyForLockScreen(reason: string): Promise<UnlockOutcome> {
  if ((await secretState().catch(() => "none")) === "plain" && (await wantsBinding())) {
    const bound = await bindPlain(reason);
    if (bound && bound.status !== "not-hardware") return promptPassed(bound.status) ? "ok" : reported(bound.status);
  }
  return systemAuthVerify(reason);
}

export async function rebindAfterPassword(password: string, reason: string): Promise<void> {
  if ((await secretState().catch(() => "sealed")) === "sealed" || !(await wantsBinding())) return;
  await bind(password, reason);
}

export type BindingStatus = "bound" | "unbound" | "os-login" | "no-password";

export async function bindingStatus(mode: string | null): Promise<BindingStatus> {
  if ((await secretState().catch(() => "none")) === "sealed") return "bound";
  if (mode === "local-nopassword") return "no-password";
  return (await isBindable(mode)) ? "unbound" : "os-login";
}

export async function enableBinding(password: string, reason: string): Promise<"wrong-password" | UnlockOutcome> {
  if (!(await isCurrentMasterPassword(password))) return "wrong-password";
  return reported(await bind(password, reason));
}

export async function disableBinding(reason: string): Promise<UnlockOutcome> {
  if ((await secretState().catch(() => "sealed")) !== "sealed") return "ok";
  // Unsealing would only yield a plain copy this device refuses to keep, so skip the prompt.
  if (!(await keepsPlainPassword())) {
    await clearSecret();
    return "ok";
  }
  return (await unbindSecret(reason)) as UnlockOutcome;
}

export async function disableWithPassword(password: string): Promise<boolean> {
  if (!(await isCurrentMasterPassword(password))) return false;
  await importSecret({ kind: "plain", value: password });
  return true;
}

export async function bindNow(reason: string): Promise<UnlockOutcome> {
  const bound = await bindPlain(reason);
  return bound ? reported(bound.status) : "unavailable";
}
