import { useEffect } from "react";
import { useVaultStore } from "@/stores/vaultStore";

/** The mobile shell shows one vault, so a selection of several (new synced vaults join it) narrows to the first. */
export function useSingleVaultSelection() {
  const selected = useVaultStore((s) => s.selectedVaultIds);
  const selectVaultOnly = useVaultStore((s) => s.selectVaultOnly);
  useEffect(() => {
    if (selected.length > 1) selectVaultOnly(selected[0]);
  }, [selected, selectVaultOnly]);
}
