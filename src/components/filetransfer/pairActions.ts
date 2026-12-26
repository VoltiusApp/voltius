import type { TFunction } from "i18next";
import { sameHosts, type PairEnds, type PairHosts, type SavedPair } from "@/services/sftpPairs";
import type { PairEntry } from "@/services/pairEntries";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { pairName } from "./hostPresentation";
import { unsavable } from "./pairGuard";

export interface PairAction {
  id: "rename" | "update" | "replace" | "delete" | "save" | "remove";
  icon: string;
  label: string;
  disabledReason?: string;
  danger?: boolean;
  run: () => void;
}

function savedActions(pair: SavedPair, shown: PairEnds | null, t: TFunction, onRename: (id: string) => void): PairAction[] {
  const { change, remove } = useSftpPairsStore.getState();
  const blocked = unsavable(shown);
  const reason = blocked ? t(`fileTransfer.pairs.${blocked}`) : undefined;
  const otherHosts = shown && !sameHosts(shown, pair) ? t("fileTransfer.pairs.updateNeedsSameHosts") : undefined;
  return [
    { id: "rename", icon: "lucide:text-cursor-input", label: t("common.action.rename"), run: () => onRename(pair.id) },
    { id: "update", icon: "lucide:folder-sync", label: t("fileTransfer.pairs.update"), disabledReason: reason ?? otherHosts, run: () => shown && change(pair.id, shown) },
    { id: "replace", icon: "lucide:replace", label: t("fileTransfer.pairs.replace"), disabledReason: reason, run: () => shown && change(pair.id, shown) },
    { id: "delete", icon: "lucide:trash-2", label: t("common.action.delete"), danger: true, run: () => remove(pair.id) },
  ];
}

export const savePair = (hosts: PairHosts, ends: PairEnds, t: TFunction): string =>
  useSftpPairsStore.getState().save({ name: pairName(hosts, t), left: ends.left, right: ends.right });

function recentActions({ pair, hosts }: PairEntry, t: TFunction, onRename: (id: string) => void): PairAction[] {
  const blocked = unsavable(pair);
  return [
    {
      id: "save", icon: "lucide:bookmark-plus", label: t("fileTransfer.pairs.saveRecent"),
      disabledReason: blocked ? t(`fileTransfer.pairs.${blocked}`) : undefined,
      run: () => { if (typeof hosts !== "string") onRename(savePair(hosts, pair, t)); },
    },
    { id: "remove", icon: "lucide:x", label: t("fileTransfer.pairs.removeRecent"), run: () => useRecentPairsStore.getState().remove(pair) },
  ];
}

export const pairActions = (entry: PairEntry, shown: PairEnds | null, t: TFunction, onRename: (id: string) => void): PairAction[] =>
  entry.saved ? savedActions(entry.pair, shown, t, onRename) : recentActions(entry, t, onRename);
