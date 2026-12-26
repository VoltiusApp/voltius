import { create } from "zustand";
import { persist } from "zustand/middleware";

interface HostTreeState {
  collapsedFolderIds: string[];
  scrollTop: number;
}

export const useHostTreeStore = create<HostTreeState>()(
  persist(
    (): HostTreeState => ({ collapsedFolderIds: [], scrollTop: 0 }),
    { name: "voltius-host-tree" },
  ),
);
