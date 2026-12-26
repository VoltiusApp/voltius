import { Fragment, useState } from "react";
import type { TFunction } from "i18next";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ContextMenu, menuTriggers, type ContextMenuItem, type MenuPos } from "@/components/shared/ContextMenu";
import { InlineNameEditor } from "@/components/shared/InlineNameEditor";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import { usePairEntries, usePairSources } from "@/hooks/usePairEntries";
import type { PairEntry } from "@/services/pairEntries";
import { PAIR_SIDES, sameEnds, type PairEnds, type PairHosts, type SavedPair } from "@/services/sftpPairs";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { hostPresentation } from "./hostPresentation";
import { pairActions } from "./pairActions";
import { reasonTitle } from "@/components/shared/greyed";

const whereTo = (pair: SavedPair, hosts: PairHosts, t: TFunction): string =>
  PAIR_SIDES.map((side) => `${hostPresentation(hosts[side], t).name}: ${pair[side].path}`).join("\n");

const CHIP = "flex items-center gap-1.5 shrink-0 px-2 h-6 rounded-md text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--t-accent)";

function PairsHeading({ saved, divider }: { saved: boolean; divider: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {divider && <span className="shrink-0 w-px h-4 mx-1 bg-(--t-border)" />}
      <span className="shrink-0 text-(--t-text-dim)" title={t(saved ? "fileTransfer.pairs.label" : "fileTransfer.pairs.recentLabel")}>
        <Icon icon={saved ? "lucide:bookmark" : "lucide:history"} width={13} />
      </span>
    </>
  );
}

const PAIR_ICON = <Icon icon="lucide:arrow-left-right" width={12} className="shrink-0" />;

/** The saved and recent pairs above the two panes: a click reopens both sides where the pair points. */
export function SavedPairsBar({ shown, renaming, onRenaming, onOpen }: {
  /** What the panes show now, once both sides are connected. */
  shown: PairEnds | null;
  /** The pair whose name is being typed. */
  renaming: string | null;
  onRenaming: (id: string | null) => void;
  onOpen: (pair: SavedPair, hosts: PairHosts) => void;
}) {
  const { t } = useTranslation();
  const change = useSftpPairsStore((s) => s.change);
  const entries = usePairEntries(usePairSources());
  const [menu, setMenu] = useState<{ entry: PairEntry; pos: MenuPos } | null>(null);

  if (entries.length === 0) return null;

  const savedCount = entries.filter((entry) => entry.saved).length;
  const menuItems = (entry: PairEntry): ContextMenuItem[] =>
    pairActions(entry, shown, t, onRenaming).map(({ id, icon, label, disabledReason, danger, run }) => (
      { label, icon, disabledReason, danger, divider: id === "delete", onClick: run }
    ));

  return (
    <div
      role="toolbar"
      aria-label={t("fileTransfer.pairs.title")}
      className="flex items-center gap-1.5 px-3 pt-3 min-w-0 shrink-0 overflow-x-auto scrollbar-none"
    >
      {entries.map((entry, i) => {
        const { pair, hosts } = entry;
        const active = !!shown && sameEnds(shown, pair);
        const heading = i === 0 || i === savedCount ? <PairsHeading saved={entry.saved} divider={i > 0} /> : null;
        const unavailable = typeof hosts === "string";
        return (
          <Fragment key={pair.id}>
            {heading}
            {renaming === pair.id ? (
              <span className={`${CHIP} max-w-96`} style={selectableChipStyle(active)}>
                {PAIR_ICON}
                <InlineNameEditor
                  value={pair.name}
                  ariaLabel={t("fileTransfer.pairs.nameLabel")}
                  className="min-w-24 bg-transparent outline-hidden [field-sizing:content]"
                  onCommit={(name) => {
                    const next = name.trim();
                    if (next && next !== pair.name) change(pair.id, { name: next });
                    onRenaming(null);
                  }}
                  onCancel={() => onRenaming(null)}
                />
              </span>
            ) : (
              <button
                type="button"
                aria-pressed={active}
                aria-disabled={unavailable}
                {...(typeof hosts === "string" ? reasonTitle(t(`fileTransfer.pairs.${hosts}`)) : { title: whereTo(pair, hosts, t) })}
                className={`${CHIP} max-w-56 ${unavailable ? "cursor-not-allowed opacity-50" : "cursor-pointer hover-edge"}`}
                style={selectableChipStyle(active)}
                onClick={() => { if (!unavailable) onOpen(pair, hosts); }}
                {...menuTriggers((pos) => setMenu({ entry, pos }))}
              >
                {PAIR_ICON}
                <span className="truncate">{pair.name}</span>
              </button>
            )}
          </Fragment>
        );
      })}
      {menu && <ContextMenu items={menuItems(menu.entry)} pos={menu.pos} onClose={() => setMenu(null)} />}
    </div>
  );
}
