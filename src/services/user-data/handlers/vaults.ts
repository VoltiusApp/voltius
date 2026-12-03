import i18n from "@/i18n";
import { useVaultStore } from "@/stores/vaultStore";
import { parseVaultsSection, vaultsSectionFrom } from "@/services/vaultSection";
import { rowsHandler } from "../handler";

// The first section that does not merge `lastWriteWins`: see `rowsHandler`.
export const vaultsHandler = rowsHandler({
  key: "vaults",
  icon: "lucide:vault",
  rows: () => {
    const { vaults, deletedVaults } = useVaultStore.getState();
    return vaultsSectionFrom(vaults, deletedVaults);
  },
  parse: parseVaultsSection,
  apply: (section) => useVaultStore.getState().applySyncedVaults(section),
  describe: (count) => i18n.t("importExport.userData.describe.vaults", { count }),
});
