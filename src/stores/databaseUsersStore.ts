import { useCallback, useEffect } from "react";
import { create } from "zustand";
import {
  dbUserChange, dbUserGrants, dbUsers, dbUserStatements, type DbGrant, type DbPrincipalChange, type DbUsersOverview,
} from "@/services/database";
import {
  changeKept, changedPick, idOf, isRef, isRow, refOf, rowKey, rowKeys, sameId, samePick, usersPrefs, type PrincipalPick, type PrincipalRef,
} from "@/lib/database/usersModel";
import { toolDatabase } from "@/components/database/tools/shared/toolDatabase";
import { registerToolDisposer } from "@/stores/databaseTools";
import { tabRecords } from "@/stores/databaseToolRun";
import { toError, useDatabaseStore } from "@/stores/databaseStore";
import { toolPrefs } from "@/stores/toolPrefs";

export interface UsersState {
  overview: DbUsersOverview | null;
  /** Read grants by row key; a change drops its principal's entries. */
  grants: Record<string, DbGrant[]>;
  /** Row key of the principal whose grants are being read. */
  pending: string | null;
  loading: boolean;
  error: Error | null;
  grantsError: { key: string; error: Error } | null;
}

export const NO_USERS: UsersState = Object.freeze<UsersState>({
  overview: null, grants: Object.freeze({}), pending: null, loading: false, error: null, grantsError: null,
});

interface DatabaseUsersStore {
  users: Record<string, UsersState>;
  watch: (sessionId: string, tabId: string) => void;
  reload: (tabId: string) => Promise<void>;
  select: (tabId: string, pick: PrincipalPick | null) => Promise<void>;
  setFilter: (tabId: string, filter: string) => void;
  statements: (tabId: string, change: DbPrincipalChange) => Promise<string[]>;
  /** "kept": the server took the change, yet what it was to remove is still there. */
  apply: (tabId: string, change: DbPrincipalChange) => Promise<ChangeOutcome>;
  dispose: (tabId: string) => Promise<void>;
}

export type ChangeOutcome = "done" | "kept";

interface Run {
  sessionId: string;
  overviewSeq: number;
  /** Bumped when cached grants go stale, so a read started before can't store its answer. */
  epoch: number;
}

const runs = new Map<string, Run>();
let overviewReads = 0;
const noTool = () => new Error("This tab is closed");

const usersPrefsOf = toolPrefs("users", usersPrefs);

const databaseOf = (sessionId: string, tabId: string): string | null => {
  const { sessions } = useDatabaseStore.getState();
  const tab = usersPrefsOf.tabIn(sessions, sessionId, tabId);
  return tab ? toolDatabase(sessions[sessionId], tab) : null;
};

export const useDatabaseUsersStore = create<DatabaseUsersStore>()((set, get) => {
  const { state, put, drop } = tabRecords<UsersState>(() => get().users, (users) => set({ users }), NO_USERS);

  const readGrants = async (tabId: string, ref: PrincipalRef, force = false) => {
    const run = runs.get(tabId);
    const key = rowKey(ref);
    if (!run || (!force && state(tabId)?.grants[key])) return;
    const epoch = run.epoch;
    put(tabId, { pending: key, grantsError: null });
    try {
      const list = await dbUserGrants(run.sessionId, databaseOf(run.sessionId, tabId), idOf(ref), ref.kind);
      if (runs.get(tabId)?.epoch !== epoch) return;
      put(tabId, { grants: { ...state(tabId)?.grants, [key]: list } });
    } catch (e) {
      const selected = usersPrefsOf.read(run.sessionId, tabId).selected;
      if (runs.get(tabId)?.epoch === epoch && isRef(selected) && rowKey(selected) === key) put(tabId, { grantsError: { key, error: toError(e) } });
    } finally {
      if (runs.has(tabId) && state(tabId)?.pending === key) put(tabId, { pending: null });
    }
  };

  const readOverview = async (tabId: string) => {
    const run = runs.get(tabId);
    if (!run) return;
    const seq = (run.overviewSeq = ++overviewReads);
    put(tabId, { loading: true });
    try {
      const overview = await dbUsers(run.sessionId, databaseOf(run.sessionId, tabId));
      if (runs.get(tabId)?.overviewSeq !== seq) return;
      put(tabId, { overview, loading: false, error: null });
      const { selected } = usersPrefsOf.read(run.sessionId, tabId);
      if (!selected) return;
      const row = overview.principals.find(isRow(selected)) ?? overview.principals.find((p) => sameId(p.id, selected));
      if (!row || selected.kind !== row.kind) usersPrefsOf.set(run.sessionId, tabId, { selected: row ? refOf(row) : null });
    } catch (e) {
      if (runs.get(tabId)?.overviewSeq === seq) put(tabId, { loading: false, error: toError(e) });
    }
  };

  const refresh = async (tabId: string, fresh: boolean) => {
    const run = runs.get(tabId);
    if (!run) return;
    if (fresh) {
      run.epoch++;
      put(tabId, { grants: {}, pending: null, grantsError: null });
    }
    const before = usersPrefsOf.read(run.sessionId, tabId).selected;
    await Promise.all([readOverview(tabId), isRef(before) ? readGrants(tabId, before, fresh) : undefined]);
    const { selected } = usersPrefsOf.read(run.sessionId, tabId);
    if (isRef(selected) && !(isRef(before) && samePick(before, selected))) await readGrants(tabId, selected, fresh);
  };

  return {
    users: {},

    watch: (sessionId, tabId) => {
      if (runs.has(tabId) || !usersPrefsOf.tab(sessionId, tabId)) return;
      runs.set(tabId, { sessionId, overviewSeq: 0, epoch: 0 });
      void refresh(tabId, false);
    },

    reload: (tabId) => refresh(tabId, true),

    select: async (tabId, pick) => {
      const run = runs.get(tabId);
      if (!run) return;
      const row = pick && state(tabId)?.overview?.principals.find(isRow(pick));
      const selected = row ? refOf(row) : pick;
      usersPrefsOf.set(run.sessionId, tabId, { selected });
      if (isRef(selected)) await readGrants(tabId, selected);
      else put(tabId, { pending: null });
    },

    setFilter: (tabId, filter) => {
      const run = runs.get(tabId);
      if (run) usersPrefsOf.set(run.sessionId, tabId, { filter });
    },

    statements: async (tabId, change) => {
      const run = runs.get(tabId);
      if (!run) throw noTool();
      return dbUserStatements(run.sessionId, databaseOf(run.sessionId, tabId), change).catch((e: unknown) => {
        throw toError(e);
      });
    },

    apply: async (tabId, change) => {
      const run = runs.get(tabId);
      if (!run) throw noTool();
      await dbUserChange(run.sessionId, databaseOf(run.sessionId, tabId), change).catch((e: unknown) => {
        throw toError(e);
      });
      if (runs.get(tabId) !== run) return "done";
      const { selected } = usersPrefsOf.read(run.sessionId, tabId);
      const target = changedPick(change);
      if (change.kind === "create") usersPrefsOf.set(run.sessionId, tabId, { selected: target });
      else if (change.kind === "drop" && selected && samePick(selected, target)) usersPrefsOf.set(run.sessionId, tabId, { selected: null });
      run.epoch++;
      const stale = new Set(rowKeys(target));
      const kept = Object.entries(state(tabId)?.grants ?? {}).filter(([key]) => !stale.has(key));
      put(tabId, { grants: Object.fromEntries(kept), pending: null });
      await refresh(tabId, false);
      const after = state(tabId);
      if (!after?.overview || after.error) return "done";
      return changeKept(change, after.overview.principals, isRef(target) ? after.grants[rowKey(target)] : undefined) ? "kept" : "done";
    },

    dispose: async (tabId) => {
      runs.delete(tabId);
      drop(tabId);
    },
  };
});

export const useUsersState = (tabId: string): UsersState => useDatabaseUsersStore((s) => s.users[tabId] ?? NO_USERS);

export const useUsersPrefs = usersPrefsOf.usePrefs;

export function useUsers(sessionId: string, tabId: string) {
  const store = useDatabaseUsersStore;
  useEffect(() => store.getState().watch(sessionId, tabId), [store, sessionId, tabId]);
  const state = useUsersState(tabId);
  const prefs = useUsersPrefs(sessionId, tabId);
  const key = isRef(prefs.selected) ? rowKey(prefs.selected) : null;
  return {
    overview: state.overview,
    grants: key ? state.grants[key] ?? null : null,
    grantsError: key !== null && state.grantsError?.key === key ? state.grantsError.error : null,
    loading: state.loading || (key !== null && state.pending === key),
    error: state.error,
    prefs,
    select: useCallback((pick: PrincipalPick | null) => store.getState().select(tabId, pick), [store, tabId]),
    setFilter: useCallback((filter: string) => store.getState().setFilter(tabId, filter), [store, tabId]),
    reload: useCallback(() => store.getState().reload(tabId), [store, tabId]),
    statements: useCallback((change: DbPrincipalChange) => store.getState().statements(tabId, change), [store, tabId]),
    apply: useCallback((change: DbPrincipalChange) => store.getState().apply(tabId, change), [store, tabId]),
  };
}

registerToolDisposer("users", (tabId) => useDatabaseUsersStore.getState().dispose(tabId));
