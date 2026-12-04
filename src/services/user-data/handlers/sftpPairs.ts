import i18n from "@/i18n";
import { parsePairsSection } from "@/services/sftpPairs";
import { pruneTombstones } from "@/services/syncedRows";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { rowsHandler } from "../handler";

export const sftpPairsHandler = rowsHandler({
  key: "sftpPairs",
  icon: "lucide:arrow-left-right",
  rows: () => pruneTombstones(useSftpPairsStore.getState().rows),
  parse: parsePairsSection,
  apply: (rows) => useSftpPairsStore.getState().applySynced(rows),
  describe: (count) => i18n.t("importExport.userData.describe.sftpPairs", { count }),
});
