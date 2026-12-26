import { hostsKey, pairHosts, type HostSources, type PairEnds, type PairHosts, type PairUnavailable, type SavedPair } from "@/services/sftpPairs";

export interface PairEntry {
  /** A recent pair has no id or name of its own: its hosts give both. */
  pair: SavedPair;
  saved: boolean;
  hosts: PairHosts | PairUnavailable;
}

export const MAX_RECENT = 5;

export const pairFolders = ({ left, right }: PairEnds): string => `${left.path} · ${right.path}`;

export const pairIcon = ({ saved }: PairEntry): string => (saved ? "lucide:bookmark" : "lucide:history");

/** Saved pairs, then recent ones: a recent pair is left out when this device cannot open it or a saved pair has its hosts. */
export function pairEntries(saved: SavedPair[], recents: PairEnds[], sources: HostSources, nameOf: (hosts: PairHosts) => string): PairEntry[] {
  const savedHosts = new Set(saved.map(hostsKey));
  return [
    ...saved.map((pair) => ({ pair, saved: true, hosts: pairHosts(pair, sources) })),
    ...recents.flatMap(({ left, right }): PairEntry[] => {
      const id = hostsKey({ left, right });
      const hosts = pairHosts({ left, right }, sources);
      if (savedHosts.has(id) || typeof hosts === "string") return [];
      return [{ pair: { id, name: nameOf(hosts), left, right }, saved: false, hosts }];
    }).slice(0, MAX_RECENT),
  ];
}
