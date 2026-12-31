import { parseRecoveryKey } from "@/services/recoveryKey";
import { TwoFactorRequiredError } from "@/services/twoFactorProof";

/** Runs `submit` with what was typed, then once more with the key it spells. */
export async function tryAsTyped<T>(typed: string, submit: (password: string) => Promise<T>): Promise<T> {
  try {
    return await submit(typed);
  } catch (e) {
    // Tried second: a chosen password can look like a badly typed key.
    const key = parseRecoveryKey(typed);
    if (e instanceof TwoFactorRequiredError || !key || key === typed) throw e;
    return submit(key);
  }
}
