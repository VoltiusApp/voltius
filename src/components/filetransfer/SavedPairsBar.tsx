import { useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { InlineNameEditor } from "@/components/shared/InlineNameEditor";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useMyDevices } from "@/services/myDevices";
import { useWslDistros } from "@/hooks/useWslDistros";
import {
  PAIR_SIDES, resolveHost, sameEndpoint, savedPairs,
  type HostSources, type PairEnds, type PairSide, type SavedPair,
} from "@/services/sftpPairs";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import type { HostChoice } from "./SFTPTypes";
import { hostPresentation } from "./hostPresentation";
import { unsavable } from "./pairGuard";

type PairHosts = Record<PairSide, HostChoice>;

/** Both hosts of a pair, or null when this device lacks one of them. */
function pairHosts(pair: SavedPair, sources: HostSources): PairHosts | null {
  const left = resolveHost(pair.left, sources);
  const right = resolveHost(pair.right, sources);
  return left && right ? { left, right } : null;
}

const whereTo = (pair: SavedPair, hosts: PairHosts, t: TFunction): string =>
  PAIR_SIDES.map((side) => `${hostPresentation(hosts[side], t).name}: ${pair[side].path}`).join("\n");

const CHIP = "flex items-center gap-1.5 shrink-0 px-2 h-6 rounded-md text-xs transition-colors";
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
  const remove = useSftpPairsStore((s) => s.remove);
  const connections = useAllConnections();
  const devices = useMyDevices();
  const wslDistros = useWslDistros();
  const pairs = useMemo(() => savedPairs(rows), [rows]);
  const [menu, setMenu] = useState<{ pair: SavedPair; x: number; y: number } | null>(null);

  if (pairs.length === 0) return null;

  const blocked = unsavable(shown);
  const menuItems = (pair: SavedPair): ContextMenuItem[] => [
    { label: t("common.action.rename"), icon: "lucide:text-cursor-input", onClick: () => onRenaming(pair.id) },
    {
      label: t("fileTransfer.pairs.update"),
      icon: "lucide:folder-sync",
      onClick: () => shown && change(pair.id, shown),
      disabledReason: blocked ? t(`fileTransfer.pairs.${blocked}`) : undefined,
    },
    { label: t("common.action.delete"), icon: "lucide:trash-2", danger: true, divider: true, onClick: () => remove(pair.id) },
  ];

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
        const active = !!shown && PAIR_SIDES.every((side) => sameEndpoint(shown[side], pair[side]));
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
        const hosts = pairHosts(pair, { connections, devices, wslDistros });
        return (
          <button
            key={pair.id}
            type="button"
            aria-pressed={active}
            aria-disabled={!hosts}
            title={hosts ? whereTo(pair, hosts, t) : t("fileTransfer.pairs.hostUnavailable")}
            className={`${CHIP} max-w-56 ${hosts ? "cursor-pointer hover-edge" : "cursor-not-allowed opacity-50"}`}
            style={selectableChipStyle(active)}
            onClick={() => hosts && onOpen(pair, hosts)}
            onContextMenu={(e) => { e.preventDefault(); setMenu({ pair, x: e.clientX, y: e.clientY }); }}
          >
            {PAIR_ICON}
            <span className="truncate">{pair.name}</span>
          </button>
        );
      })}
      {menu && <ContextMenu items={menuItems(menu.pair)} pos={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
