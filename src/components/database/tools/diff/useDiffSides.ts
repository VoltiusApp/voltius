import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Connection, DatabaseEngine } from "@/types";
import type { DbDiffProgress, DbEndpoint, DbSchemaTree } from "@/services/database";
import {
  canonicalDatabase, hasOwnSchema, isBusy, schemaOf, useDatabaseStore, type DbQueryTab, type DbSessionState,
} from "@/stores/databaseStore";
import { busyElsewhere, type ToolPhase } from "@/stores/databaseToolRun";
import { connectionForSession, useSessionStore } from "@/stores/sessionStore";
import {
  compareBlocker, endpointKey, endpointOptions, orient, pickableSchemas, scopeTables, sideSchema, type CompareReadiness, type DiffHost,
  type DiffSides, type EndpointOption,
} from "@/lib/database/diffModel";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { databaseEntries } from "../../shared/databaseEntries";
import { useLoadSchemas } from "../../shared/useLoadSchemas";
import { needsDatabase, toolDatabaseName } from "../shared/toolDatabase";

export interface DiffEnd {
  side: "tab" | "other";
  endpoint: DbEndpoint;
  engine: DatabaseEngine;
  name: string;
  database: string;
  connection: Connection | undefined;
  tree: DbSchemaTree | null;
  loading: boolean;
  schema: { options: string[]; value: string; chosen: string | null } | null;
}

function diffHost(sessionId: string, host: string, session: DbSessionState): DiffHost {
  return {
    sessionId,
    host,
    engine: session.engine,
    entries: databaseEntries(session.engine, session.databases)?.map(({ database, name }) => ({ database, name })) ?? null,
    defaultName: session.databases?.default ?? null,
    ownSchema: hasOwnSchema(session),
  };
}

/** `preferred` stands in for an unpicked schema once the side is known to have it. */
function diffEnd(
  side: DiffEnd["side"], endpoint: DbEndpoint, session: DbSessionState, names: { name: string; database: string; connection: Connection | undefined },
  picked: string | null, preferred: string | null = null,
): DiffEnd {
  const { tree, loading } = schemaOf(session, endpoint.database);
  const engine = session.engine;
  const chosen = picked ?? (preferred && tree?.schemas.some((s) => s.name === preferred) ? preferred : null);
  const schema = pickableSchemas(engine)
    ? { options: tree?.schemas.map((s) => s.name) ?? [], value: sideSchema(tree, engine, chosen) ?? "", chosen }
    : null;
  return { side, endpoint, engine, ...names, tree, loading, schema };
}

export function useScope(end: DiffEnd | null) {
  const tree = end?.tree ?? null;
  const engine = end?.engine;
  const schema = end?.schema?.value ?? null;
  return useMemo(() => (engine ? scopeTables(tree, engine, schema) : null), [tree, engine, schema]);
}

/** i18n keys naming the sides; `blocked` prefixes the keys of why the run can't start. */
export interface SideTexts {
  title: string; sourceHint: string; targetHint: string; pick: string; direction: string; noOthers: string; blocked: string;
}

const DIFF_TEXTS: SideTexts = {
  title: "database.diff.sides",
  sourceHint: "database.diff.sourceHint",
  targetHint: "database.diff.targetHint",
  pick: "database.diff.compareWith",
  direction: "database.diff.direction",
  noOthers: "database.diff.noOthers",
  blocked: "database.diff.blocked",
};

/** `withSelf`: the tab's own database and schema may be the other side too, as a copy's target. */
export function useDiffSides(
  { sessionId, session, tab, connection, connected }: { sessionId: string; session: DbSessionState; tab: DbQueryTab; connection: Connection; connected: boolean },
  sides: DiffSides & { phase: ToolPhase },
  { withSelf = false, texts = DIFF_TEXTS }: { withSelf?: boolean; texts?: SideTexts } = {},
) {
  const { t } = useTranslation();
  const terminals = useSessionStore((s) => s.sessions);
  const workspaces = useDatabaseStore((s) => s.sessions);
  const loadDatabases = useDatabaseStore((s) => s.loadDatabases);
  const loadSchema = useDatabaseStore((s) => s.loadSchema);
  useLoadSchemas(sessionId, connected, [tab.database]);

  const others = useMemo(
    () => terminals.filter((x) => x.type === "database" && x.status === "connected" && x.id !== sessionId && workspaces[x.id]),
    [terminals, workspaces, sessionId],
  );
  const hostName = connectionDisplayName(connection);
  const self: DbEndpoint = useMemo(() => ({ sessionId, database: canonicalDatabase(session, tab.database) }), [sessionId, session, tab.database]);
  const options = useMemo(
    () => endpointOptions(self, [diffHost(sessionId, hostName, session), ...others.map((x) => diffHost(x.id, x.connectionName, workspaces[x.id]))], withSelf),
    [self, sessionId, hostName, session, others, workspaces, withSelf],
  );

  const unlisted = others.filter((x) => !workspaces[x.id].databases).map((x) => x.id).join(" ");
  useEffect(() => {
    for (const id of unlisted.split(" ").filter(Boolean)) void loadDatabases(id);
  }, [unlisted, loadDatabases]);

  const wanted = sides.other && endpointKey(sides.other);
  const other: EndpointOption | null = options.find((o) => endpointKey(o.endpoint) === wanted) ?? null;
  const otherKey = other && endpointKey(other.endpoint);
  useEffect(() => {
    if (!otherKey) return;
    const [id, database] = JSON.parse(otherKey) as [string, string | null];
    void loadSchema(id, database);
  }, [otherKey, loadSchema]);

  const preset = tab.tool?.table?.schema ?? null;
  const tabName = toolDatabaseName(session, tab, connection);
  const tabEnd = diffEnd("tab", self, session, { name: tabName, database: tabName, connection }, sides.tabSchema ?? preset);
  const otherSession = other && workspaces[other.endpoint.sessionId];
  const ownHost = other?.endpoint.sessionId === sessionId;
  const otherName = other && (ownHost ? other.name : t("database.diff.onHost", { database: other.name, host: other.host }));
  const otherTerminal = !ownHost && other ? others.find((x) => x.id === other.endpoint.sessionId) : undefined;
  const otherConnection = ownHost ? connection : otherTerminal && connectionForSession(otherTerminal);
  const otherEnd = other && otherSession && otherName
    ? diffEnd("other", other.endpoint, otherSession, { name: otherName, database: other.name, connection: otherConnection }, sides.otherSchema, preset)
    : null;
  const sameEndpoint = !!other && endpointKey(other.endpoint) === endpointKey(self);
  const inSchema = (end: DiffEnd | null) => (end && sameEndpoint && end.schema ? { ...end, name: `${end.name} · ${end.schema.value}` } : end);
  const { source, target } = orient<DiffEnd | null>(sides.swapped, inSchema(tabEnd), inSchema(otherEnd));
  const ends = source && target ? { source: source.endpoint, target: target.endpoint } : null;
  const unscoped = (end: DiffEnd | null) => !!end?.schema && !!end.tree && !end.schema.value;
  const readiness: CompareReadiness = {
    connected,
    noDatabase: needsDatabase(session, tab),
    noOther: !ends,
    noSchema: unscoped(tabEnd) || unscoped(otherEnd),
    sameSchema: !withSelf && sameEndpoint && tabEnd.schema?.value === otherEnd?.schema?.value,
    busy: busyElsewhere(session, sides.phase),
    otherBusy: !!other && !!otherSession && other.endpoint.sessionId !== sessionId && isBusy(otherSession),
  };
  const blocked = (more: Partial<CompareReadiness> = {}) => {
    const key = compareBlocker({ ...readiness, ...more }, texts.blocked);
    return key && t(key, { name: unscoped(tabEnd) ? tabEnd.name : otherEnd?.name });
  };
  const busy = sides.phase === "running" ? t(`${texts.blocked}.running`) : undefined;
  /** "Waiting for …" while the side the run needs next is busy with something else. */
  const waiting = (progress: DbDiffProgress<unknown> | null) => {
    const end = progress?.waiting && (progress.side === "source" ? source : target);
    return end ? t("database.diff.waiting", { name: end.name }) : null;
  };
  return { options, other, tabEnd, otherEnd, source, target, ends, busy, blocked, waiting, texts };
}

export type DiffSidesView = ReturnType<typeof useDiffSides>;
