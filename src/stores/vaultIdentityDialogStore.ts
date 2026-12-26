import { create } from "zustand";
import { focusedWorkspaceWindow } from "./workspaceWindowScope";

interface VaultIdentityDialogState {
  teamId: string | null;
  windowId: string | null;
  open: (teamId: string) => void;
  close: () => void;
}

export const useVaultIdentityDialogStore = create<VaultIdentityDialogState>((set) => ({
  teamId: null,
  windowId: null,
  open: (teamId) => set({ teamId, windowId: focusedWorkspaceWindow()?.id ?? null }),
  close: () => set({ teamId: null, windowId: null }),
}));
