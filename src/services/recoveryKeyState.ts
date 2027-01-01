/**
 * Whether an account's password is a generated key, and whether its owner kept it. Known only on this device:
 * "received" came from another device, which may be the only one that knows more.
 */
export type RecoveryKeyState = "saved" | "unsaved" | "received";
const entry = (accountId: string) => `voltius.recovery-key.${accountId}`;
const PENDING = entry("pending");

/** Before the account is opened here: its id may only be known once a crash could already have hidden this. */
export const expectRecoveryKey = (state: RecoveryKeyState): void => localStorage.setItem(PENDING, state);

export function rememberRecoveryKey(accountId: string, state: RecoveryKeyState): void {
  localStorage.setItem(entry(accountId), state);
  localStorage.removeItem(PENDING);
}

export const recoveryKeyState = (accountId: string | null): RecoveryKeyState | null =>
  accountId ? (localStorage.getItem(entry(accountId)) as RecoveryKeyState | null) : null;

export const mayBeOnlyCopy = (accountId: string): boolean => ["unsaved", "received"].includes(recoveryKeyState(accountId) ?? "");

/** The server knows whether the account uses a key; only this device knows whether it was saved. */
export function noteServerRecoveryKey(accountId: string, uses: boolean): void {
  if (!uses) localStorage.removeItem(entry(accountId));
  else if (!recoveryKeyState(accountId)) {
    rememberRecoveryKey(accountId, (localStorage.getItem(PENDING) as RecoveryKeyState | null) ?? "saved");
  }
}
