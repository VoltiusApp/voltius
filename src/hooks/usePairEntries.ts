import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { pairName } from "@/components/filetransfer/hostPresentation";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useWslDistros } from "@/hooks/useWslDistros";
import { useMyDevices } from "@/services/myDevices";
import { pairEntries, type PairEntry } from "@/services/pairEntries";
import { savedPairs, type HostSources } from "@/services/sftpPairs";
import { useRecentPairsStore } from "@/stores/recentPairsStore";
import { useSftpPairsStore } from "@/stores/sftpPairsStore";
import { usePlatform } from "@/utils/platform";

export function usePairSources(): HostSources {
  const connections = useAllConnections();
  const devices = useMyDevices();
  const wslDistros = useWslDistros();
  const os = usePlatform();
  return useMemo(() => ({ connections, devices, wslDistros, os }), [connections, devices, wslDistros, os]);
}

/** Every pair to offer, saved ones first. Pass memoized `sources`. */
export function usePairEntries(sources: HostSources): PairEntry[] {
  const { t } = useTranslation();
  const rows = useSftpPairsStore((s) => s.rows);
  const recents = useRecentPairsStore((s) => s.rows);
  return useMemo(() => pairEntries(savedPairs(rows), recents, sources, (hosts) => pairName(hosts, t)), [rows, recents, sources, t]);
}

/** The first `limit` pairs for a short list, those this device cannot open last. */
export const shortPairList = (entries: PairEntry[], limit: number): PairEntry[] =>
  [...entries].sort((a, b) => Number(typeof a.hosts === "string") - Number(typeof b.hosts === "string")).slice(0, limit);
