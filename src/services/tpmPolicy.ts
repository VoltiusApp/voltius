import { lockedBool, policySourceOf, usePolicyLock } from "@/stores/policyStore";

export const TPM_POLICY_KEY = "security.systemAuthRequireTpm";

export const requiresTpm = (): boolean => lockedBool(TPM_POLICY_KEY) === true;

export function useRequiresTpm(): boolean {
  const lock = usePolicyLock(TPM_POLICY_KEY);
  return lock.locked && lock.value === true;
}

export const tpmTeams = (): string[] => policySourceOf(TPM_POLICY_KEY)?.teams ?? [];
