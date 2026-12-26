// One implementation per settings domain. Register in registry.ts.
// Adding a new domain = new handler file + one entry in USER_DATA_HANDLERS.

import { pushSettingsChange } from "@/stores/remoteApplyGuard";
import { isAliveRow, mergeRows, newestRowTimestamp, type RowClock, type SyncedRows } from "@/services/syncedRows";

export interface UserDataHandler {
  readonly key: string;
  readonly icon: string;

  // Read current state from stores. Must be side-effect free: mergeUserDataBundle
  // calls this on the absent-section path, outside of any explicit export flow.
  export(): unknown;

  // Exported data as other devices get it, where that differs. `import` takes both forms.
  toWire?(data: unknown): unknown;

  // Write exported state to stores, all before the first await: a remote
  // apply's guard only covers the synchronous part.
  import(data: unknown): Promise<void>;

  // LWW merge: returns the winning value and whether local was overwritten by remote.
  merge(
    local: unknown,
    remote: unknown,
    localTs: string,
    remoteTs: string,
  ): { value: unknown; updated: boolean; updatedAt?: string };

  // ISO timestamp of the most recent local change to this domain.
  getTimestamp(): string;

  // Stamp this domain (or only the setting at `path`) as changed now, so the
  // next merge publishes local values. Called when the user switches sync back on.
  touch(path?: string): void;

  // Short human-readable summary of current state, e.g. "3 custom themes".
  describe(): string;
}

// The default merge: whichever side is missing loses, otherwise the newer
// timestamp wins. Every handler so far wants exactly this.
export const lastWriteWins: UserDataHandler["merge"] = (local, remote, localTs, remoteTs) => {
  if (!local) return { value: remote, updated: true };
  if (!remote) return { value: local, updated: false };
  if (remoteTs > localTs) return { value: remote, updated: true };
  return { value: local, updated: false };
};

/**
 * A section that is a keyed map of rows instead of one value. It merges row by
 * row (see `services/syncedRows`), so its clock is its newest row's and switching
 * sync back on has nothing to stamp: publishing the rows is enough.
 */
export function rowsHandler<R extends RowClock>(def: {
  key: string;
  icon: string;
  rows: () => SyncedRows<R>;
  parse: (data: unknown) => SyncedRows<R>;
  apply: (rows: SyncedRows<R>) => void;
  describe: (alive: number) => string;
}): UserDataHandler {
  return {
    key: def.key,
    icon: def.icon,
    export: def.rows,
    import: async (data) => def.apply(def.parse(data)),
    merge: (local, remote) => mergeRows(def.parse(local), def.parse(remote)),
    getTimestamp: () => newestRowTimestamp(def.rows()),
    touch: pushSettingsChange,
    describe: () => def.describe(Object.values(def.rows()).filter(isAliveRow).length),
  };
}
