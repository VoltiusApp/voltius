import { useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ContextMenu, menuTriggers, type ContextMenuItem, type MenuPos } from "@/components/shared/ContextMenu";
import { InlineNameEditor } from "@/components/shared/InlineNameEditor";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useMyDevices } from "@/services/myDevices";
import { useWslDistros } from "@/hooks/useWslDistros";
import { usePlatform } from "@/utils/platform";
import {
  PAIR_SIDES, pairHosts, sameEnds, savedPairs,
  type PairEnds, type PairHosts, type SavedPair,
} from "@/services/sftpPairs";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { hostPresentation } from "./hostPresentation";
import { pairActions } from "./pairActions";
import { reasonTitle } from "@/components/shared/greyed";

const whereTo = (pair: SavedPair, hosts: PairHosts, t: TFunction): string =>
  PAIR_SIDES.map((side) => `${hostPresentation(hosts[side], t).name}: ${pair[side].path}`).join("\n");

const CHIP = "flex items-center gap-1.5 shrink-0 px-2 h-6 rounded-md text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--t-accent)";
const PAIR_ICON = <Icon icon="lucide:arrow-left-right" width={12} className="shrink-0" />;

/** The saved pairs above the two panes: a click reopens both sides where the pair points. */
export function SavedPairsBar({ shown, renaming, onRenaming, onOpen }: {
  /** What the panes show now, once both sides are connected. */
  shown: PairEnds | null;
  /** The pair whose name is being typed. */
  renaming: string | null;
  onRenaming: (id: string | null) => void;
  onOpen: (pair: SavedPair, hosts: PairHosts) => void;
}) {
  const { t } = useTranslation();
  const rows = useSftpPairsStore((s) => s.rows);
  const change = useSftpPairsStore((s) => s.change);
  const connections = useAllConnections();
  const devices = useMyDevices();
  const wslDistros = useWslDistros();
  const os = usePlatform();
  const pairs = useMemo(() => savedPairs(rows), [rows]);
  const [menu, setMenu] = useState<{ pair: SavedPair; pos: MenuPos } | null>(null);

  if (pairs.length === 0) return null;

  const menuItems = (pair: SavedPair): ContextMenuItem[] =>
    pairActions(pair, shown, t, onRenaming).map(({ id, icon, label, disabledReason, danger, run }) => (
      { label, icon, disabledReason, danger, divider: id === "delete", onClick: run }
    ));

  return (
    <div
      role="toolbar"
      aria-label={t("fileTransfer.pairs.label")}
      className="flex items-center gap-1.5 px-3 pt-3 min-w-0 shrink-0 overflow-x-auto scrollbar-none"
    >
      <span className="shrink-0 text-(--t-text-dim)" title={t("fileTransfer.pairs.label")}>
        <Icon icon="lucide:bookmark" width={13} />
      </span>
      {pairs.map((pair) => {
        const active = !!shown && sameEnds(shown, pair);
        if (renaming === pair.id) {
          return (
            <span key={pair.id} className={`${CHIP} max-w-96`} style={selectableChipStyle(active)}>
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
          );
        }
        const hosts = pairHosts(pair, { connections, devices, wslDistros, os });
        const unavailable = typeof hosts === "string";
        return (
          <button
            key={pair.id}
            type="button"
            aria-pressed={active}
            aria-disabled={unavailable}
            {...(typeof hosts === "string" ? reasonTitle(t(`fileTransfer.pairs.${hosts}`)) : { title: whereTo(pair, hosts, t) })}
            className={`${CHIP} max-w-56 ${unavailable ? "cursor-not-allowed opacity-50" : "cursor-pointer hover-edge"}`}
            style={selectableChipStyle(active)}
            onClick={() => { if (!unavailable) onOpen(pair, hosts); }}
            {...menuTriggers((pos) => setMenu({ pair, pos }))}
          >
            {PAIR_ICON}
            <span className="truncate">{pair.name}</span>
          </button>
        );
      })}
      {menu && <ContextMenu items={menuItems(menu.pair)} pos={menu.pos} onClose={() => setMenu(null)} />}
    </div>
  );
}
