import { lockedBool, usePolicyLock } from "@/stores/policyStore";

export const TPM_POLICY_KEY = "security.systemAuthRequireTpm";

export const requiresTpm = (): boolean => lockedBool(TPM_POLICY_KEY) === true;

export function useRequiresTpm(): boolean {
  const lock = usePolicyLock(TPM_POLICY_KEY);
  return lock.locked && lock.value === true;
}

/** The policy covers Windows Hello only; an unknown platform is held to it. Null (not resolved yet) is not decided. */
export const tpmPolicyAppliesTo = (platform: string | null): boolean =>
  platform === "windows" || platform === "unknown";
