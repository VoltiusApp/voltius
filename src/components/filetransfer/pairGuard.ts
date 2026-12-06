import { namesTeamHost, sameEnds, type PairEnds } from "@/services/sftpPairs";
import { isTeamConnection } from "@/services/teamConnectionIds";

export type PairBlock = "needsBothSides" | "noTeamHosts" | "alreadySaved";

/**
 * Why the two panes cannot be kept as a pair: a side is not connected, one
 * shows a team host, or a pair in `saved` already points there. A pair is
 * written to disk and to the personal sync blob, where nothing about a team host belongs.
 */
export const unsavable = (ends: PairEnds | null, saved: PairEnds[] = []): PairBlock | null => {
  if (!ends) return "needsBothSides";
  if (namesTeamHost(ends, isTeamConnection)) return "noTeamHosts";
  return saved.some((pair) => sameEnds(pair, ends)) ? "alreadySaved" : null;
};
