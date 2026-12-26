import type { TFunction } from "i18next";
import { PAIR_SIDES, sameHosts, type PairEnds, type PairHosts, type SavedPair } from "@/services/sftpPairs";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { hostPresentation } from "./hostPresentation";
import { unsavable } from "./pairGuard";

export interface PairAction {
  id: "rename" | "update" | "replace" | "delete";
  icon: string;
  label: string;
  disabledReason?: string;
  danger?: boolean;
  run: () => void;
}

export function pairActions(pair: SavedPair, shown: PairEnds | null, t: TFunction, onRename: (id: string) => void): PairAction[] {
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
  useSftpPairsStore.getState().save({ name: PAIR_SIDES.map((side) => hostPresentation(hosts[side], t).name).join(" ↔ "), ...ends });
