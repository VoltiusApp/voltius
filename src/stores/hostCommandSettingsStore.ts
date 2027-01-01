import { create } from "zustand";
import { persist } from "zustand/middleware";
import { touchAppSetting } from "./appSettingsTimestampStore";

/** Longest global command the editor and sync accept; the same limit as a host's own field. */
export const MAX_GLOBAL_PRE_COMMAND = 4096;

const GLOBAL_PRE_COMMAND_KEY = "appSettings.preCommand";

interface HostCommandSettingsState {
  /** Run in every shell of a host that follows it. Plain text, so it syncs without a vault lookup. */
  globalPreCommand: string;
  setGlobalPreCommand: (value: string) => void;
}

export const useHostCommandSettingsStore = create<HostCommandSettingsState>()(
  persist(
    (set) => ({
      globalPreCommand: "",
      setGlobalPreCommand: (value) => {
        set({ globalPreCommand: value.slice(0, MAX_GLOBAL_PRE_COMMAND) });
        touchAppSetting(GLOBAL_PRE_COMMAND_KEY);
      },
    }),
    {
      name: "voltius-host-commands",
      version: 1,
      // Saved locally and received from peers: keep only a string of the limit.
      merge: (persisted, current) => {
        const raw = (persisted as { globalPreCommand?: unknown } | undefined)?.globalPreCommand;
        return { ...current, globalPreCommand: typeof raw === "string" ? raw.slice(0, MAX_GLOBAL_PRE_COMMAND) : "" };
      },
    },
  ),
);

/** The global pre-command outside React (non-reactive). */
export function globalPreCommand(): string {
  return useHostCommandSettingsStore.getState().globalPreCommand;
}
