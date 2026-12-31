import { resetVault } from "@/services/vault";
import { keepRecoveryKeyFirst } from "@/services/recoveryKeyMemory";

/** Erases the vault on this device and starts over; resolves false when the user kept it to save their key. */
export async function resetDevice(): Promise<boolean> {
  if (!(await keepRecoveryKeyFirst())) return false;
  await resetVault();
  window.location.reload();
  return true;
}
