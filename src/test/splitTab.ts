import type { SplitTab } from "@/stores/layoutStore";

/** Split tab "T": pane p1 (session p1s) beside the active pane p2 (session p2s). */
export const twoPaneSplit: SplitTab = {
  id: "T",
  root: {
    type: "split", id: "sp", direction: "h", ratio: 0.5,
    first: { type: "leaf", id: "p1", sessionId: "p1s" },
    second: { type: "leaf", id: "p2", sessionId: "p2s" },
  },
  activePaneId: "p2",
  maximizedPaneId: null,
  broadcastActive: false,
};
