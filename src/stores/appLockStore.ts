import { create } from "zustand";
import type { LockKind } from "@/services/account";

interface AppLockStore {
  kind: LockKind | null;
  hydrate: () => Promise<void>;
  lockScreen: () => Promise<void>;
  unlock: () => Promise<void>;
}

export const useAppLockStore = create<AppLockStore>()((set) => {
  const apply = async (kind: LockKind | null) => {
    set({ kind });
    const { setAppLock } = await import("@/services/account");
    return setAppLock(kind);
  };
  return {
    kind: null,
    hydrate: async () => {
      const { getAppLock } = await import("@/services/account");
      set({ kind: await getAppLock() });
    },
    lockScreen: () => apply("screen"),
    unlock: () => apply(null),
  };
});
