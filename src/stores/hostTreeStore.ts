import { create } from "zustand";
import { persist } from "zustand/middleware";

export const HOST_TREE_WIDTH = { default: 264, min: 200, max: 480 } as const;

interface HostTreeState {
  open: boolean;
  width: number;
  collapsedFolderIds: string[];
  scrollTop: number;
}

export const useHostTreeStore = create<HostTreeState>()(
  persist(
    (): HostTreeState => ({ open: true, width: HOST_TREE_WIDTH.default, collapsedFolderIds: [], scrollTop: 0 }),
    { name: "voltius-host-tree" },
  ),
);

export const toggleHostTree = () => useHostTreeStore.setState((s) => ({ open: !s.open }));
