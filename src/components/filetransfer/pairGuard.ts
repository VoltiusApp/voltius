import { namesTeamHost, type PairEnds } from "@/services/sftpPairs";
import { isTeamConnection } from "@/services/teamConnectionIds";

/**
 * Why the two panes cannot be kept as a pair: a side is not connected, or one
 * shows a team host. A pair is written to disk and to the personal sync blob,
 * where nothing about a team host belongs.
 */
export const unsavable = (ends: PairEnds | null): "needsBothSides" | "noTeamHosts" | null =>
  !ends ? "needsBothSides" : namesTeamHost(ends, isTeamConnection) ? "noTeamHosts" : null;
