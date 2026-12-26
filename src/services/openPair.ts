import { isDirOn } from "@/services/sftpLastDir";
import { PAIR_SIDES, sameHostRef, type HostRef, type PairEnds, type PairSide } from "@/services/sftpPairs";

export interface PaneNow {
  ref: HostRef | null;
  sftpId: string | null;
  connected: boolean;
}

// A pane already on the pair's host only changes folder, so nothing asks for a password again;
// `jumps` lets the last pair opened win when folder checks answer out of order.
export function openPairOn(
  pair: PairEnds,
  now: Record<PairSide, PaneNow>,
  jumps: Record<PairSide, number>,
  act: { connect: (side: PairSide, path: string) => void; jump: (side: PairSide, sftpId: string | null, path: string) => void },
): void {
  for (const side of PAIR_SIDES) {
    const { ref, sftpId, connected } = now[side];
    const { path } = pair[side];
    const jump = ++jumps[side];
    if (!connected || !ref || !sameHostRef(ref, pair[side])) {
      act.connect(side, path);
      continue;
    }
    // No folder asked for: the pane keeps the one it shows.
    if (!path) continue;
    void isDirOn(sftpId, path).then((found) => {
      if (found && jumps[side] === jump) act.jump(side, sftpId, path);
    });
  }
}
