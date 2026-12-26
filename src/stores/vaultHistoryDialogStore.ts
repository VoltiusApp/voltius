import { startTrialOrCheckout } from "@/services/promos";
import { useSubscriptionStore } from "./subscriptionStore";
import { createDialogFlag } from "./dialogFlag";

const flag = createDialogFlag();

export const useVaultHistoryDialogStore = flag.useFlag;
export const closeVaultHistory = flag.close;

export const offerVaultHistoryTrial = () => void startTrialOrCheckout("pro", "vault_history");

/** Opens the vault history, or the Pro offer on a Free account. */
export function openVaultHistory(): void {
  if (useSubscriptionStore.getState().isPro) flag.open();
  else offerVaultHistoryTrial();
}
