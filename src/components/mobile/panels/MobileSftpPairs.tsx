import { Fragment, useMemo, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import type { HostChoice } from "@/components/filetransfer/SFTPTypes";
import { pairActions } from "@/components/filetransfer/pairActions";
import { useAllConnections } from "@/hooks/useAllConnections";
import { usePairEntries } from "@/hooks/usePairEntries";
import { useMyDevices } from "@/services/myDevices";
import type { PairEntry } from "@/services/pairEntries";
import {
  namesLocal, sameEnds,
  type PairEnds, type PairHosts, type PairSide, type PairUnavailable, type SavedPair,
} from "@/services/sftpPairs";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import BottomSheet from "../sheets/BottomSheet";
import RenameSheet from "../sheets/RenameSheet";
import { SheetActionRow } from "../sheets/SheetActionRow";
import RowActionsButton from "../RowActionsButton";
import { useLongPress } from "../useLongPress";
import { tapOrExplain } from "../tapOrExplain";
import type { SftpPaneTarget } from "./sftpSelectionCore";
import { reasonTitle } from "@/components/shared/greyed";

export type PairTargets = Record<PairSide, SftpPaneTarget>;

export const paneTargetOf = (host: HostChoice): SftpPaneTarget | null =>
  host.kind === "remote" ? { kind: "connection", id: host.connection.id } : host.kind === "device" ? { kind: "device", device: host.device } : null;

/** Where each pane goes for a pair, or why this device cannot open it: mobile has no local pane, whatever OS saved it. */
export function pairTargets(pair: PairEnds, hosts: PairHosts | PairUnavailable): PairTargets | PairUnavailable | "noLocalPane" {
  if (namesLocal(pair)) return "noLocalPane";
  if (typeof hosts === "string") return hosts;
  const left = paneTargetOf(hosts.left);
  const right = paneTargetOf(hosts.right);
  return left && right ? { left, right } : "noLocalPane";
}

function PairChip({ pair, active, reason, onOpen, onActions }: {
  pair: SavedPair; active: boolean; reason?: string; onOpen: () => void; onActions: () => void;
}) {
  const { t } = useTranslation();
  const press = useLongPress(onActions, tapOrExplain(reason, onOpen));
  return (
    <span className="relative shrink-0 flex">
      <button data-mobile-pair={pair.id} aria-pressed={active} aria-disabled={!!reason || undefined} {...reasonTitle(reason)}
        className="flex items-center gap-1.5 px-3 h-9 max-w-56 rounded-full text-sm aria-disabled:opacity-50"
        style={selectableChipStyle(active)} {...press}>
        <Icon icon="lucide:arrow-left-right" width={14} className="shrink-0" />
        <span className="truncate">{pair.name}</span>
      </button>
      <RowActionsButton attr="data-mobile-pair-actions" value={pair.id} label={t("common.action.moreOptions")} name={pair.name} onTap={onActions} />
    </span>
  );
}

/** The saved and recent pairs above the panes: a tap opens both, a long-press offers what can be done with one. */
export default function MobileSftpPairs({ shown, renaming, onRenaming, onOpen }: {
  shown: PairEnds | null;
  renaming: string | null;
  onRenaming: (id: string | null) => void;
  onOpen: (pair: SavedPair, targets: PairTargets) => void;
}) {
  const { t } = useTranslation();
  const change = useSftpPairsStore((s) => s.change);
  const connections = useAllConnections();
  const devices = useMyDevices();
  const entries = usePairEntries(useMemo(() => ({ connections, devices, wslDistros: [], os: null }), [connections, devices]));
  const [sheetFor, setSheetFor] = useState<PairEntry | null>(null);
  const renamingPair = entries.find(({ pair }) => pair.id === renaming)?.pair;

  if (entries.length === 0) return null;

  const firstRecent = entries.find((entry) => !entry.saved);

  return (
    <>
      <div role="toolbar" aria-label={t("fileTransfer.pairs.title")} data-mobile-pairs
        className="shrink-0 flex items-center gap-2 px-3 py-2 overflow-x-auto scrollbar-none">
        {entries.map((entry) => {
          const { pair, hosts } = entry;
          const targets = pairTargets(pair, hosts);
          return (
            <Fragment key={pair.id}>
              {entry === firstRecent && (
                <span role="img" aria-label={t("fileTransfer.pairs.recentLabel")} data-mobile-recent-pairs className="shrink-0 text-(--t-text-dim)">
                  <Icon icon="lucide:history" width={15} />
                </span>
              )}
              <PairChip pair={pair} active={!!shown && sameEnds(shown, pair)}
                reason={typeof targets === "string" ? t(`fileTransfer.pairs.${targets}`) : undefined}
                onOpen={() => { if (typeof targets !== "string") onOpen(pair, targets); }} onActions={() => setSheetFor(entry)} />
            </Fragment>
          );
        })}
      </div>
      {sheetFor && (
        <BottomSheet title={sheetFor.pair.name} onClose={() => setSheetFor(null)}>
          {pairActions(sheetFor, shown, t, onRenaming).map((a) => (
            <SheetActionRow key={a.id} attr="pair-action" it={{
              icon: a.icon, label: a.label, slug: a.id, danger: a.danger, disabledReason: a.disabledReason,
              onTap: () => { setSheetFor(null); a.run(); },
            }} />
          ))}
        </BottomSheet>
      )}
      {renamingPair && (
        <RenameSheet title={t("fileTransfer.pairs.nameLabel")} initial={renamingPair.name} attr="pair-rename"
          onClose={() => onRenaming(null)} onSubmit={(name) => change(renamingPair.id, { name })} />
      )}
    </>
  );
}
