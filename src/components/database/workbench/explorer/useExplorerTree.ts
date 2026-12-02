// State of one session's explorer tree: schemas from the catalog, loaded node
// data, expansion, filter, selection, plus the row actions (open, toggle,
// retry). Kept apart from the Explorer markup so the component stays small.
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { supportedKinds } from "@/lib/database/metadata";
import { objectKinds, type DatabaseEngine, type ObjectKind, type ObjectRef } from "@/lib/database/types";
import { invalidateCatalog, useSchemas } from "@/stores/databaseCatalogStore";
import { findSession, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { openObjectTab, setExplorer } from "../tabActions";
import { snapshotReader, useCatalogSnapshot, useLiveLoadable } from "./catalogLoaders";
import type { RowEvents } from "./ExplorerRow";
import {
  buildTree,
  initialExpansion,
  nodeId,
  refFromKey,
  type RetryTarget,
  type TreeRow,
} from "./treeModel";

function kindsFor(engine: DatabaseEngine): readonly ObjectKind[] {
  try {
    return supportedKinds(engine);
  } catch {
    // The metadata layer has no kind list for this engine: offer every kind and
    // let each folder report its own loading error instead of hiding the tree.
    return objectKinds;
  }
}

function refs(keys: readonly string[]): ObjectRef[] {
  return keys.map(refFromKey).filter((ref): ref is ObjectRef => ref !== null);
}

export function rowSchema(row: TreeRow): string | null {
  switch (row.kind) {
    case "schema":
      return row.schema.name;
    case "folder":
      return row.schema;
    case "object":
      return row.object.schema;
    case "shortcut":
    case "group":
    case "column":
    case "index":
    case "foreign-key":
      return row.ref.schema;
    default:
      return null;
  }
}

/** The object a row stands for (columns and keys stand for their table). */
export function rowObject(row: TreeRow): ObjectRef | null {
  if (row.kind === "object") return row.object;
  if (row.kind === "shortcut" || row.kind === "column" || row.kind === "index" || row.kind === "foreign-key" || row.kind === "group")
    return row.ref;
  return null;
}

function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function useExplorerTree(session: WorkbenchSession, onMenu: RowEvents["onMenu"]) {
  const schemasState = useLiveLoadable(useSchemas(session));
  const { status, data: schemaList, error } = schemasState;
  const kinds = useMemo(() => kindsFor(session.engine), [session.engine]);
  const [snapshot, report] = useCatalogSnapshot();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const initialized = useRef(false);

  useEffect(() => {
    if (initialized.current || !schemaList) return;
    initialized.current = true;
    setExpanded((prev) => new Set([...prev, ...initialExpansion(schemaList)]));
  }, [schemaList]);

  const pinned = useMemo(() => refs(session.pinned), [session.pinned]);
  const recent = useMemo(() => refs(session.recent), [session.recent]);
  const model = useMemo(
    () =>
      buildTree(
        {
          schemas: { status, data: schemaList, error },
          kinds,
          ...snapshotReader(session.id, snapshot),
          pinned,
          recent,
        },
        { expanded, filter: deferredFilter },
      ),
    [status, schemaList, error, kinds, session.id, snapshot, pinned, recent, expanded, deferredFilter],
  );
  const defaultSchema = schemaList?.find((s) => s.isDefault)?.name;

  // Row handlers stay stable for the memoized rows; they read current values from a ref.
  const latest = useRef({ defaultSchema, reloadSchemas: schemasState.reload, onMenu });
  useEffect(() => {
    latest.current = { defaultSchema, reloadSchemas: schemasState.reload, onMenu };
  });

  const events = useMemo<RowEvents>(() => {
    const sessionId = session.id;
    const toggle = (row: TreeRow) => setExpanded((prev) => toggled(prev, row.id));
    const retry = (target: RetryTarget) => {
      if (target.kind === "schemas") latest.current.reloadSchemas();
      else invalidateCatalog(sessionId, target.kind === "objects" ? target.schema : target.ref.schema);
    };
    return {
      onSelect: (row) => {
        setSelectedId(row.id);
        const schema = rowSchema(row);
        if (schema && findSession(sessionId)?.explorer.schema !== schema)
          setExplorer(sessionId, { schema });
      },
      onToggle: toggle,
      onRetry: retry,
      onMenu: (row, pos) => latest.current.onMenu(row, pos),
      onActivate: (row) => {
        if (row.kind === "status") {
          if (row.retry) retry(row.retry);
          return;
        }
        const object = rowObject(row);
        if (!object) return toggle(row);
        const view = row.kind === "object" || row.kind === "shortcut" ? undefined : "structure";
        openObjectTab(sessionId, object, { view, defaultSchema: latest.current.defaultSchema });
      },
    };
  }, [session.id]);

  return {
    model,
    filter,
    setFilter,
    selectedId,
    setSelectedId,
    defaultSchema,
    events,
    report,
    collapseAll: () => setExpanded(new Set([nodeId.section("pinned"), nodeId.section("recent")])),
  };
}
