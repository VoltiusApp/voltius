// Per-session cache of catalog metadata. Explorer, editor completion, table
// tabs and tools read through these hooks so each query runs once per
// session until something invalidates it (DDL, refresh button).
import { useEffect, useSyncExternalStore } from "react";
import {
  allColumns,
  describeTable,
  listDatabases,
  listObjects,
  listSchemas,
} from "@/lib/database/metadata";
import { contextFor } from "@/lib/database/sessionQueue";
import type { DatabaseSession } from "@/lib/database/client";
import type {
  DbObject,
  ObjectKind,
  ObjectRef,
  SchemaInfo,
  TableDetails,
} from "@/lib/database/types";

export interface Loadable<T> {
  status: "idle" | "loading" | "ready" | "error";
  data?: T;
  error?: string;
}

type Session = Pick<DatabaseSession, "id" | "engine" | "database">;

const entries = new Map<string, Loadable<unknown>>();
const inflight = new Map<string, Promise<unknown>>();
/** Bumped per session by invalidateCatalog/dropCatalog; older loads are stale. */
const epochs = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function cacheKey(sessionId: string, ...parts: string[]) {
  return JSON.stringify([sessionId, ...parts]);
}

function ownerOf(key: string): string {
  return (JSON.parse(key) as string[])[0];
}

function epochOf(sessionId: string): number {
  return epochs.get(sessionId) ?? 0;
}

const IDLE: Loadable<never> = { status: "idle" };

function read<T>(key: string): Loadable<T> {
  return (entries.get(key) as Loadable<T> | undefined) ?? IDLE;
}

/**
 * Loads `key` once; later calls share the in-flight promise or the cached
 * value. A load that settles after its session's cache was invalidated or
 * dropped (and that no longer owns its key) still resolves for its caller but
 * does not write into the cache, so a closed session is not repopulated.
 */
export function load<T>(key: string, fetch: () => Promise<T>, force = false): Promise<T> {
  const cached = entries.get(key) as Loadable<T> | undefined;
  if (!force && cached?.status === "ready") return Promise.resolve(cached.data as T);
  const running = inflight.get(key) as Promise<T> | undefined;
  if (!force && running) return running;
  const owner = ownerOf(key);
  const epoch = epochOf(owner);
  entries.set(key, { ...cached, status: "loading", error: undefined });
  emit();
  const settle = (entry: Loadable<T>) => {
    const current = inflight.get(key) === promise;
    if (current) inflight.delete(key);
    if (!current && epochOf(owner) !== epoch) return;
    entries.set(key, entry);
    emit();
  };
  const promise: Promise<T> = fetch().then(
    (data) => {
      settle({ status: "ready", data });
      return data;
    },
    (error: unknown) => {
      settle({ status: "error", error: String(error) });
      throw error;
    },
  );
  inflight.set(key, promise);
  return promise;
}

function useLoadable<T>(
  key: string | null,
  fetch: () => Promise<T>,
): Loadable<T> & { reload: () => void } {
  useSyncExternalStore(subscribe, () => version);
  const state = key ? read<T>(key) : IDLE;
  // Depending on the status as well reloads a mounted view after
  // invalidateCatalog() dropped its entry back to "idle".
  const status = state.status;
  useEffect(() => {
    if (key && status === "idle") void load(key, fetch).catch(() => undefined);
    // `fetch` closes over the same inputs that build `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, status]);
  return {
    ...state,
    reload: () => {
      if (key) void load(key, fetch, true).catch(() => undefined);
    },
  };
}

export const catalogKeys = {
  databases: (s: string) => cacheKey(s, "databases"),
  schemas: (s: string) => cacheKey(s, "schemas"),
  objects: (s: string, schema: string, kind: ObjectKind) =>
    cacheKey(s, "objects", schema, kind),
  table: (s: string, ref: ObjectRef) =>
    cacheKey(s, "table", ref.schema, ref.name, ref.kind),
  columns: (s: string) => cacheKey(s, "all-columns"),
};

export function fetchDatabases(session: Session): Promise<string[]> {
  return load(catalogKeys.databases(session.id), () => listDatabases(contextFor(session)));
}
export function fetchSchemas(session: Session): Promise<SchemaInfo[]> {
  return load(catalogKeys.schemas(session.id), () => listSchemas(contextFor(session)));
}
export function fetchObjects(
  session: Session,
  schema: string,
  kind: ObjectKind,
): Promise<DbObject[]> {
  return load(catalogKeys.objects(session.id, schema, kind), () =>
    listObjects(contextFor(session), schema, kind),
  );
}
export function fetchTableDetails(session: Session, ref: ObjectRef): Promise<TableDetails> {
  return load(catalogKeys.table(session.id, ref), () =>
    describeTable(contextFor(session), ref),
  );
}
export function fetchAllColumns(session: Session): Promise<Record<string, string[]>> {
  return load(catalogKeys.columns(session.id), () => allColumns(contextFor(session)));
}

export function useDatabases(session: Session) {
  return useLoadable(catalogKeys.databases(session.id), () =>
    listDatabases(contextFor(session)),
  );
}
export function useSchemas(session: Session) {
  return useLoadable(catalogKeys.schemas(session.id), () =>
    listSchemas(contextFor(session)),
  );
}
/** Pass `schema` null to keep the hook idle (e.g. collapsed tree node). */
export function useObjects(session: Session, schema: string | null, kind: ObjectKind) {
  return useLoadable(
    schema === null ? null : catalogKeys.objects(session.id, schema, kind),
    () => listObjects(contextFor(session), schema ?? "", kind),
  );
}
export function useTableDetails(session: Session, ref: ObjectRef | null) {
  return useLoadable(ref ? catalogKeys.table(session.id, ref) : null, () =>
    describeTable(contextFor(session), ref as ObjectRef),
  );
}
/** "schema.table" → column names, for editor completion. */
export function useAllColumns(session: Session) {
  return useLoadable(catalogKeys.columns(session.id), () =>
    allColumns(contextFor(session)),
  );
}

/**
 * Drops cached metadata after DDL or on refresh. Without `schema` the whole
 * session cache goes; with it only that schema's objects and tables plus the
 * completion cache.
 */
export function invalidateCatalog(sessionId: string, schema?: string) {
  epochs.set(sessionId, epochOf(sessionId) + 1);
  const affected = (key: string) => {
    const [owner, kind, keySchema] = JSON.parse(key) as string[];
    if (owner !== sessionId) return false;
    return (
      schema === undefined ||
      kind === "all-columns" ||
      ((kind === "objects" || kind === "table") && keySchema === schema)
    );
  };
  for (const key of [...entries.keys()]) if (affected(key)) entries.delete(key);
  // Loads started before this point return the old metadata: later callers
  // must not share them, and their results must not land in the cache.
  for (const key of [...inflight.keys()]) if (affected(key)) inflight.delete(key);
  emit();
}


/** Forget everything about a closed session. */
export function dropCatalog(sessionId: string) {
  invalidateCatalog(sessionId);
}
