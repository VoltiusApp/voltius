import { create } from "zustand";
import { persist } from "zustand/middleware";
import { pushSettingsChange, remoteApplyTimestamp, settingsStamp } from "./remoteApplyGuard";
import { useAdminDefaultsStore } from "./adminDefaultsStore";
import { useSyncPrefsStore } from "./syncPrefsStore";
import { writeUnlessLocked } from "./policyStore";
import { keysForDomain, relPath, relPaths, settingKey } from "@/services/user-data/settingKeys";

const APP_SETTING_LEAVES = () => keysForDomain("appSettings").flatMap(relPaths);

/** The clocks an edit of the setting `id` moves. */
export function leavesOf(id: string): string[] {
  const key = settingKey(id);
  return key ? relPaths(key) : [relPath(id)];
}

interface AppSettingsTimestampStore {
  // The section's clock, for peers that merge the section as a whole.
  updatedAt: string;
  // Per-leaf clocks keyed by path within the section, e.g. "terminal.cursorStyle".
  clocks: Record<string, string>;
  touch(leaves?: string[]): void;
  adoptClocks(clocks: Record<string, string>): void;
}

export const useAppSettingsTimestampStore = create<AppSettingsTimestampStore>()(
  persist(
    (set) => ({
      updatedAt: new Date(0).toISOString(),
      clocks: {},
      touch: (leaves = APP_SETTING_LEAVES()) => {
        const at = settingsStamp();
        // A remote apply sets leaf clocks once, from the merge, via adoptClocks.
        const remote = remoteApplyTimestamp() !== null;
        set((s) => ({
          updatedAt: at,
          clocks: remote ? s.clocks : { ...s.clocks, ...Object.fromEntries(leaves.map((l) => [l, at])) },
        }));
        pushSettingsChange();
      },
      adoptClocks: (clocks) => set((s) => {
        const merged = { ...s.clocks };
        for (const [leaf, at] of Object.entries(clocks)) {
          if (typeof at === "string" && at > (merged[leaf] ?? "")) merged[leaf] = at;
        }
        return { clocks: merged };
      }),
    }),
    {
      name: "voltius-app-settings-ts",
      version: 1,
      // Before per-leaf clocks every leaf carried the section's clock.
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as { updatedAt?: string; clocks?: Record<string, string> };
        if (version < 1 && state.updatedAt) {
          // Not the `alsoAt` leaves: those versions had none.
          state.clocks = Object.fromEntries(keysForDomain("appSettings").map((k) => [relPath(k.id), state.updatedAt!]));
        }
        return state as AppSettingsTimestampStore;
      },
    },
  ),
);

let adminWriteDepth = 0;

export const isAdminDefaultWrite = (): boolean => adminWriteDepth > 0;

// Covers only fn's synchronous part, like withRemoteApply.
export function withAdminDefaultWrite<T>(fn: () => T): T {
  adminWriteDepth++;
  try {
    return fn();
  } finally {
    adminWriteDepth--;
  }
}

// Only a leaf this device syncs moves the clocks; unsynced leaves would republish stale values as newest.
export function touchAppSetting(id: string, leaves = leavesOf(id)): void {
  if (adminWriteDepth > 0) return;
  const synced = settingKey(id) !== undefined && useSyncPrefsStore.getState().isSettingSynced(id);
  if (remoteApplyTimestamp() === null || synced) useAdminDefaultsStore.getState().clear(id);
  if (synced || remoteApplyTimestamp() !== null) useAppSettingsTimestampStore.getState().touch(leaves);
}

export function writeAndTouch(id: string, write: () => void): void {
  write();
  touchAppSetting(id);
}

export const writeAndTouchUnlessLocked = (id: string, write: () => void): void =>
  writeUnlessLocked(id, () => writeAndTouch(id, write));
