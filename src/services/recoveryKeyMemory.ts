import { getAccountId } from "@/services/authTokens";
import { readPasswordWithSystemAuth } from "@/services/vaultBinding";
import { appToast } from "@/services/appToast";
import { readPlainSecret, secretState } from "@/services/vaultSecret";
import { useRecoveryKeyPrompt } from "@/stores/recoveryKeyPromptStore";
import i18n from "@/i18n";

/** Whether an account's password is a generated key, and whether its owner said they kept it. Known only on this device. */
type Memory = "saved" | "unsaved";
const entry = (accountId: string) => `voltius.recovery-key.${accountId}`;

export const rememberRecoveryKey = (accountId: string, state: Memory): void => localStorage.setItem(entry(accountId), state);
export const recoveryKeyState = (accountId: string | null): Memory | null =>
  accountId ? (localStorage.getItem(entry(accountId)) as Memory | null) : null;

/** The server knows whether the account uses a key; only this device knows whether it was saved. */
export function noteServerRecoveryKey(accountId: string, uses: boolean): void {
  if (!uses) localStorage.removeItem(entry(accountId));
  else if (!recoveryKeyState(accountId)) rememberRecoveryKey(accountId, "saved");
}

export const holdsUnsavedRecoveryKey = async (): Promise<boolean> =>
  recoveryKeyState(await getAccountId().catch(() => null)) === "unsaved";

/** The key or password stored on this device; asks the OS to confirm the user when it can. */
export async function readStoredPassword(): Promise<string | null> {
  const { outcome, password } = await readPasswordWithSystemAuth(i18n.t("layout.recoveryKey.reason"));
  return outcome === "unavailable" ? readPlainSecret().catch(() => null) : password;
}

/**
 * Call before erasing the copy of a password this device holds. For a key nobody saved yet it is the only one,
 * so it is shown first; resolves false when the user closed it without confirming they kept it.
 */
export async function keepRecoveryKeyFirst(account?: { account_id: string; master_password?: string | null }): Promise<boolean> {
  const accountId = account?.account_id ?? (await getAccountId().catch(() => null));
  if (!accountId || recoveryKeyState(accountId) !== "unsaved") return true;
  if (!account && (await secretState()) === "none") return true;
  const key = account ? account.master_password : await readStoredPassword();
  if (!key) {
    if (account) appToast("warning", i18n.t("layout.recoveryKey.openAccountFirst"));
    return false;
  }
  return useRecoveryKeyPrompt.getState().ask(accountId, key);
}
