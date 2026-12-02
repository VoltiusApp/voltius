// Bridges the catalog store's per-key hooks to the explorer's flat tree. The
// tree is built from many lazily loaded nodes, and hooks cannot run in a loop,
// so each expanded node mounts an invisible loader that subscribes to its
// catalog entry and reports it into one snapshot map the tree model reads.
import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  catalogKeys,
  useObjects,
  useTableDetails,
  type Loadable,
} from "@/stores/databaseCatalogStore";
import type { DatabaseSession } from "@/lib/database/client";
import type { DbObject, ObjectKind, ObjectRef, TableDetails } from "@/lib/database/types";
import type { TreeModel } from "./treeModel";

type Session = Pick<DatabaseSession, "id" | "engine" | "database">;
type Live<T> = Loadable<T> & { reload: () => void };
type Report = (key: string, value: Loadable<unknown>) => void;

export type CatalogSnapshot = ReadonlyMap<string, Loadable<unknown>>;

/**
 * Reloads a mounted catalog hook after its entry was invalidated (DDL,
 * refresh): the store drops the entry and the hook would otherwise sit idle.
 */
export function useLiveLoadable<T>(state: Live<T>): Live<T> {
  const seen = useRef(false);
  const reload = useRef(state.reload);
  useEffect(() => {
    reload.current = state.reload;
  });
  useEffect(() => {
    if (state.status !== "idle") seen.current = true;
    else if (seen.current) reload.current();
  }, [state.status]);
  return state;
}

export function useCatalogSnapshot(): [CatalogSnapshot, Report] {
  const [snapshot, setSnapshot] = useState<CatalogSnapshot>(() => new Map());
  const report = useCallback<Report>((key, value) => {
    setSnapshot((prev) => {
      const current = prev.get(key);
      if (
        current &&
        current.status === value.status &&
        current.data === value.data &&
        current.error === value.error
      )
        return prev;
      return new Map(prev).set(key, value);
    });
  }, []);
  return [snapshot, report];
}

function useReport<T>(key: string, state: Live<T>, report: Report) {
  const { status, data, error } = useLiveLoadable(state);
  useEffect(() => report(key, { status, data, error }), [key, status, data, error, report]);
}

// Loaders take the session as primitives so memo() holds while the workbench
// session object changes for unrelated reasons (status, last activity).
type SessionProps = { id: string; engine: Session["engine"]; database: string; report: Report };

const ObjectsLoader = memo(function ObjectsLoader({
  id, engine, database, report, schema, kind,
}: SessionProps & { schema: string; kind: ObjectKind }) {
  const state = useObjects({ id, engine, database }, schema, kind);
  useReport(catalogKeys.objects(id, schema, kind), state, report);
  return null;
});

const DetailsLoader = memo(function DetailsLoader({
  id, engine, database, report, schema, name, kind,
}: SessionProps & ObjectRef) {
  const ref = { schema, name, kind };
  useReport(catalogKeys.table(id, ref), useTableDetails({ id, engine, database }, ref), report);
  return null;
});

/** Mounts one loader per node the tree model asked for. */
export function CatalogLoaders({
  session, wanted, report,
}: { session: Session; wanted: TreeModel["wanted"]; report: Report }) {
  return (
    <>
      {wanted.objects.map(({ schema, kind }) => (
        <ObjectsLoader
          key={catalogKeys.objects(session.id, schema, kind)}
          id={session.id}
          engine={session.engine}
          database={session.database}
          report={report}
          schema={schema}
          kind={kind}
        />
      ))}
      {wanted.details.map((object) => (
        <DetailsLoader
          key={catalogKeys.table(session.id, object)}
          id={session.id}
          engine={session.engine}
          database={session.database}
          report={report}
          schema={object.schema}
          name={object.name}
          kind={object.kind}
        />
      ))}
    </>
  );
}

/** Snapshot lookups shaped for the tree model. */
export function snapshotReader(sessionId: string, snapshot: CatalogSnapshot) {
  const idle: Loadable<never> = { status: "idle" };
  return {
    objects: (schema: string, kind: ObjectKind) =>
      (snapshot.get(catalogKeys.objects(sessionId, schema, kind)) ?? idle) as Loadable<DbObject[]>,
    details: (ref: ObjectRef) =>
      (snapshot.get(catalogKeys.table(sessionId, ref)) ?? idle) as Loadable<TableDetails>,
  };
}
