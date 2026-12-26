import { useEffect } from "react";
import type { PairEnds } from "@/services/sftpPairs";
import { useRecentPairsStore } from "@/stores/recentPairsStore";

/** Keeps the pair the panes show as the latest recent one, following its folders. `shown` is null until both sides are connected. */
export function useRecordPair(shown: PairEnds | null): void {
  const key = shown && JSON.stringify(shown);
  useEffect(() => {
    if (shown) useRecentPairsStore.getState().note(shown);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
