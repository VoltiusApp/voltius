import type { SplitTab } from "@/stores/layoutStore";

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
