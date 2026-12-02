// Lists kept per vault scope (saved queries, query history): cached in memory,
// persisted through the encrypted workbench store. A null scope (a connection
// that is not saved in a vault) keeps its list in memory only.
import { useEffect, useSyncExternalStore } from "react";
import { storeGet, storeSet, type StoreKind } from "@/lib/database/client";

export interface ScopedListState<T> {
  status: "idle" | "loading" | "ready" | "error";
  items: T[];
  error?: string;
}

export interface ListCodec<T> {
  /** Throws on corrupt data so a later save never overwrites it with an empty list. */
  parse: (json: string | null) => T[];
  serialize: (items: T[]) => string;
}

export interface ScopedList<T> {
  load: (scope: string | null, force?: boolean) => Promise<T[]>;
  read: (scope: string | null) => ScopedListState<T>;
  /** Applies `change` to the loaded list and persists the result. */
  update: (scope: string | null, change: (items: T[]) => T[]) => Promise<T[]>;
  useList: (scope: string | null) => ScopedListState<T> & { reload: () => void };
}

const MEMORY_KEY = "\0memory";

export function createScopedList<T>(
  kind: StoreKind,
  codec: ListCodec<T>,
  persistDelayMs = 0,
): ScopedList<T> {
  const states = new Map<string, ScopedListState<T>>();
  const loading = new Map<string, Promise<T[]>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const writes = new Map<string, Promise<void>>();
  const listeners = new Set<() => void>();
  let version = 0;

  const idle: ScopedListState<T> = { status: "idle", items: [] };
  const keyOf = (scope: string | null) => scope ?? MEMORY_KEY;
  const emit = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const set = (key: string, state: ScopedListState<T>) => {
    states.set(key, state);
    emit();
  };
  const read = (scope: string | null): ScopedListState<T> =>
    states.get(keyOf(scope)) ?? idle;

  function load(scope: string | null, force = false): Promise<T[]> {
    const key = keyOf(scope);
    const current = states.get(key);
    if (!force && current?.status === "ready") return Promise.resolve(current.items);
    if (scope === null) {
      set(key, { status: "ready", items: current?.items ?? [] });
      return Promise.resolve(read(scope).items);
    }
    const running = loading.get(key);
    if (running) return running;
    set(key, { status: "loading", items: current?.items ?? [] });
    const promise = storeGet(scope, kind)
      .then((json) => codec.parse(json))
      .then(
        (items) => {
          loading.delete(key);
          set(key, { status: "ready", items });
          return items;
        },
        (error: unknown) => {
          loading.delete(key);
          set(key, { status: "error", items: current?.items ?? [], error: String(error) });
          throw error;
        },
      );
    loading.set(key, promise);
    return promise;
  }

  function persist(scope: string): Promise<void> {
    const key = keyOf(scope);
    const previous = writes.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => storeSet(scope, kind, codec.serialize(read(scope).items)))
      .catch((error: unknown) => {
        set(key, { ...read(scope), error: String(error) });
        throw error;
      });
    writes.set(key, next);
    return next;
  }

  function schedule(scope: string): Promise<void> {
    if (persistDelayMs <= 0) return persist(scope);
    const key = keyOf(scope);
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        void persist(scope).catch(() => undefined);
      }, persistDelayMs),
    );
    return Promise.resolve();
  }

  async function update(scope: string | null, change: (items: T[]) => T[]): Promise<T[]> {
    const items = await load(scope);
    const next = change(items);
    set(keyOf(scope), { status: "ready", items: next });
    if (scope !== null) await schedule(scope);
    return next;
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function useList(scope: string | null) {
    useSyncExternalStore(subscribe, () => version);
    useEffect(() => {
      if (read(scope).status === "idle") void load(scope).catch(() => undefined);
    }, [scope]);
    return {
      ...read(scope),
      reload: () => void load(scope, true).catch(() => undefined),
    };
  }

  return { load, read, update, useList };
}
