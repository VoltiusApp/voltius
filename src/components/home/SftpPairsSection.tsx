import { useTranslation } from "react-i18next";
import { cardGridProps } from "@/components/shared/cardGrid";
import { reasonTitle } from "@/components/shared/greyed";
import { PairAvatars } from "@/components/shared/PairAvatars";
import { shortPairList, usePairEntries, usePairSources } from "@/hooks/usePairEntries";
import { pairFolders } from "@/services/pairEntries";
import { useUIStore } from "@/stores/uiStore";

const MAX_CARDS = 4;

export function SftpPairsSection() {
  const { t } = useTranslation();
  const openSftpPair = useUIStore((s) => s.openSftpPair);
  const entries = shortPairList(usePairEntries(usePairSources()), MAX_CARDS);
  if (entries.length === 0) return null;

  return (
    <div className="mb-8">
      <h2 className="text-xs font-bold uppercase section-label tracking-widest mb-4 text-(--t-text-dim)">
        {t("fileTransfer.pairs.title")}
      </h2>
      <div {...cardGridProps("grid", "wide")}>
        {entries.map(({ pair, hosts }) => (
          <button
            key={pair.id}
            type="button"
            disabled={typeof hosts === "string"}
            className="surface-glass surface-glass-interactive flex items-center gap-3 w-full min-w-0 px-3 py-3 rounded-xl cursor-pointer text-left disabled:cursor-not-allowed disabled:opacity-60"
            {...reasonTitle(typeof hosts === "string" && t(`fileTransfer.pairs.${hosts}`))}
            onClick={() => { if (typeof hosts !== "string") openSftpPair({ pair, hosts }); }}
          >
            <PairAvatars hosts={hosts} size={30} />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium truncate text-(--t-text-primary)">{pair.name}</span>
              <span className="block font-mono text-xs truncate text-(--t-text-dim)">{pairFolders(pair)}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
