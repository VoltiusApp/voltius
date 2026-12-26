import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { hostPresentation, pairName } from "@/components/filetransfer/hostPresentation";
import { buildMyDevices } from "@/services/myDevices";
import { pairEntries, pairIcon } from "@/services/pairEntries";
import {
  PAIR_SIDES, hostRefOf, namesLocal, sameHostRef, savedPairs,
  type HostRef, type HostSources, type PairEnds, type PendingPair,
} from "@/services/sftpPairs";
import { findAnyConnection } from "@/stores/connectionStore";
import { useLanSyncStore } from "@/stores/lanSyncStore";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import type { Connection } from "@/types";
import { getPlatformSync } from "@/utils/platform";

export interface SftpPartner {
  id: string;
  icon: string;
  label: string;
  /** The folder on the partner's side. */
  hint?: string;
  disabledReason?: string;
  open?: PendingPair;
}

const LOCAL: HostRef = { kind: "local" };

const namesHost = (pair: PairEnds, ref: HostRef) => PAIR_SIDES.some((side) => sameHostRef(pair[side], ref));

// Read on the spot: every host card runs this, so it must not subscribe to devices or list WSL distros.
function sourcesFor(pairs: PairEnds[]): HostSources {
  const ends = pairs.flatMap((pair) => PAIR_SIDES.map((side) => pair[side]));
  const { peers, known } = useLanSyncStore.getState();
  return {
    connections: ends.flatMap((end) => (end.kind === "remote" ? findAnyConnection(end.connectionId) ?? [] : [])),
    devices: buildMyDevices({ selfId: "", peers, known }),
    wslDistros: ends.flatMap((end) => (end.kind === "local" && end.wslDistro ? [end.wslDistro] : [])),
    os: getPlatformSync(),
  };
}

/** What a host can be opened with in SFTP: the other side of its pairs, this machine, or a host to pick. */
export function useSftpPartners(connection: Connection, localPane: boolean): SftpPartner[] {
  const { t } = useTranslation();
  const host = { kind: "remote" as const, connection };
  const ref = hostRefOf(host);
  const rows = useSftpPairsStore((s) => s.rows);
  const saved = useMemo(() => savedPairs(rows).filter((pair) => namesHost(pair, ref)), [rows, connection.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const recents = useRecentPairsStore(useShallow((s) => s.rows.filter((pair) => namesHost(pair, ref))));

  const pairs = [...saved, ...recents];
  const entries = pairs.length > 0 ? pairEntries(saved, recents, sourcesFor(pairs), (hosts) => pairName(hosts, t)) : [];
  const partners = entries.map((entry): SftpPartner => {
    const { pair, hosts } = entry;
    const side = sameHostRef(pair.left, ref) ? "right" : "left";
    const reason = !localPane && namesLocal(pair) ? "noLocalPane" : typeof hosts === "string" ? hosts : null;
    return {
      id: pair.id,
      icon: pairIcon(entry),
      label: typeof hosts === "string" ? pair.name : hostPresentation(hosts[side], t).name,
      hint: pair[side].path,
      disabledReason: reason ? t(`fileTransfer.pairs.${reason}`) : undefined,
      open: typeof hosts === "string" ? undefined : { pair, hosts },
    };
  });

  const withLocal: SftpPartner[] = localPane && !entries.some(({ pair }) => namesHost(pair, LOCAL)) ? [{
    id: "local",
    icon: "lucide:monitor",
    label: t("fileTransfer.common.localMachine"),
    open: { pair: { left: { ...ref, path: "" }, right: { kind: "local", path: "" } }, hosts: { left: host, right: { kind: "local" } } },
  }] : [];
  return [...partners, ...withLocal, { id: "other", icon: "lucide:search", label: t("hosts.card.sftpOtherHost"), open: { first: connection } }];
}
