import { getAccountId } from "@/services/authTokens";
import { readPasswordWithSystemAuth } from "@/services/vaultBinding";
import { getSavedAccounts } from "@/services/savedAccounts";
import { readPlainSecret, secretState } from "@/services/vaultSecret";
import { useRecoveryKeyPrompt } from "@/stores/recoveryKeyPromptStore";
import i18n from "@/i18n";

/** Whether an account's password is a generated key, and whether its owner said they kept it. Known only on this device. */
type Memory = "saved" | "unsaved";
const entry = (accountId: string) => `voltius.recovery-key.${accountId}`;
const PENDING = entry("pending");

/** Before registering: the account id may only be known once a crash could already have hidden what the user chose. */
export const expectRecoveryKey = (state: Memory): void => localStorage.setItem(PENDING, state);
export function rememberRecoveryKey(accountId: string, state: Memory): void {
  localStorage.setItem(entry(accountId), state);
  localStorage.removeItem(PENDING);
}
export const recoveryKeyState = (accountId: string | null): Memory | null =>
  accountId ? (localStorage.getItem(entry(accountId)) as Memory | null) : null;

/** The server knows whether the account uses a key; only this device knows whether it was saved. */
export function noteServerRecoveryKey(accountId: string, uses: boolean): void {
  if (!uses) localStorage.removeItem(entry(accountId));
  else if (!recoveryKeyState(accountId)) rememberRecoveryKey(accountId, localStorage.getItem(PENDING) === "unsaved" ? "unsaved" : "saved");
}

/** Whether this device's stored copy is the only one the user has. */
export async function holdsUnsavedRecoveryKey(): Promise<boolean> {
  const accountId = await getAccountId().catch(() => null);
  return recoveryKeyState(accountId) === "unsaved" && (await secretState()) !== "none";
}

/** The key or password stored on this device; asks the OS to confirm the user when it can. */
export async function readStoredPassword(): Promise<string | null> {
  const { outcome, password } = await readPasswordWithSystemAuth(i18n.t("layout.recoveryKey.reason"));
  return outcome === "unavailable" ? readPlainSecret().catch(() => null) : password;
}

type Kept = { account_id: string; email?: string | null; master_password?: string | null };

/**
 * Call before erasing the copy of a password this device holds. For a key nobody saved yet it is the only one,
 * so it is shown first; resolves false when the user closed it without confirming they kept it.
 */
export async function keepRecoveryKeyFirst(account?: Kept): Promise<boolean> {
  if (!account) {
    if (!(await holdsUnsavedRecoveryKey())) return true;
    const accountId = (await getAccountId())!;
    return useRecoveryKeyPrompt.getState().ask({ accountId, key: await readStoredPassword() });
  }
  const { account_id: accountId, master_password: key, email } = account;
  if (!key || recoveryKeyState(accountId) !== "unsaved") return true;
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
