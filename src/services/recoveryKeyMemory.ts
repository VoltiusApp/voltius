import { getAccountId } from "@/services/authTokens";
import { readPasswordWithSystemAuth } from "@/services/vaultBinding";
import { getSavedAccounts } from "@/services/savedAccounts";
import { mayBeOnlyCopy, recoveryKeyState } from "@/services/recoveryKeyState";
import { readPlainSecret, secretState } from "@/services/vaultSecret";
import { useRecoveryKeyPrompt } from "@/stores/recoveryKeyPromptStore";
import i18n from "@/i18n";

/** Whether this device's stored copy is the only one the user has. */
export async function holdsUnsavedRecoveryKey(): Promise<boolean> {
  return recoveryKeyState(await getAccountId().catch(() => null)) === "unsaved" && (await secretState()) !== "none";
}

/** The key or password stored on this device; asks the OS to confirm the user when it can. */
export async function readStoredPassword(): Promise<string | null> {
  const { outcome, password } = await readPasswordWithSystemAuth(i18n.t("layout.recoveryKey.reason"));
  return outcome === "unavailable" ? readPlainSecret().catch(() => null) : password;
}

type Kept = { account_id: string; email?: string | null; master_password?: string | null };

/**
 * Call before erasing the copy of a password this device holds. For a key nobody saved yet it may be the only one,
 * so it is shown first; resolves false when the user closed it without confirming they kept it.
 */
export async function keepRecoveryKeyFirst(account?: Kept): Promise<boolean> {
  if (!account) {
    const accountId = await getAccountId().catch(() => null);
    if (!accountId || !mayBeOnlyCopy(accountId) || (await secretState()) === "none") return true;
    return useRecoveryKeyPrompt.getState().ask({ accountId, key: await readStoredPassword() });
  }
  const { account_id: accountId, master_password: key, email } = account;
  if (!key || !mayBeOnlyCopy(accountId)) return true;
  return useRecoveryKeyPrompt.getState().ask({ accountId, key, email });
}

/** The same for the other accounts in the switcher, before their plain passwords are dropped. */
export async function keepSwitcherRecoveryKeysFirst(): Promise<boolean> {
  const active = await getAccountId().catch(() => null);
  for (const account of await getSavedAccounts()) {
    if (account.account_id !== active && !(await keepRecoveryKeyFirst(account))) return false;
  }
  return true;
}
