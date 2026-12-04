import { useEffect, useState, type ComponentProps, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import type { DbSchemaNode, DbSchemaTree, DbTableNode } from "@/services/database";
import { SERVER_LEVEL, dbKey, hasOwnSchema, schemaOf, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { ConnectionAvatar } from "@/components/shared/ConnectionAvatar";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import { PanelHeaderIconButton } from "@/components/shared/Panel";
import { ReadOnlyBadge } from "@/components/shared/ReadOnlyBadge";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { FOLDER_ICON_COLOR } from "@/lib/conceptIcons";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { databaseSubtitle } from "@/utils/connectionType";
import { toggled } from "@/utils/toggled";
import { EnvironmentPill } from "@/components/shared/HostPill";
import { ColumnTypeTag, CountTag, DATABASE_ICON, DefaultTag, SchemaTreeRow, columnIcon, tableGroups, tableIcon } from "./shared/SchemaTreeRow";
import { LoadError, SchemaLoadState } from "./shared/SchemaLoadState";
import { TableExportStrip, menuItems, useTableExportChoices } from "./shared/ExportControls";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import type { TableRef } from "@/lib/database/sql";
import { databaseEntries, type DbEntry } from "./shared/databaseEntries";

type TableTarget = { table: TableRef; database: string | null };
type MenuContent = Pick<ComponentProps<typeof ContextMenu>, "header" | "items">;

export function SchemaExplorer({ sessionId, connection, connected, style }: {
  sessionId: string; connection: Connection; connected: boolean; style?: CSSProperties;
}) {
  const { t } = useTranslation();
  const session = useDbSession(sessionId);
  const openTable = useDatabaseStore((s) => s.openTable);
  const loadSchema = useDatabaseStore((s) => s.loadSchema);
  const reloadSchemas = useDatabaseStore((s) => s.reloadSchemas);
  const addTab = useDatabaseStore((s) => s.addTab);
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [flippedDatabases, setFlippedDatabases] = useState<ReadonlySet<string>>(new Set());
  const [openTables, setOpenTables] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const menu = useContextMenu();
  const [menuTarget, setMenuTarget] = useState<TableTarget | { entry: DbEntry } | null>(null);
  const exportChoices = useTableExportChoices(sessionId, session, connected);
  const entries = session ? databaseEntries(session.engine, session.databases) : null;
  const treeOf = (database: string | null) => (session ? schemaOf(session, database).tree : null);
  const loading = !!session && Object.values(session.schemas).some((schema) => schema.loading);
  const settings = connection.database;
  const needle = filter.trim().toLowerCase();
  const expanded = (entry: DbEntry) => entry.isDefault !== flippedDatabases.has(entry.name);
  const openDatabases = entries?.filter(expanded).map((e) => e.database) ?? [];
  const openKey = JSON.stringify(openDatabases);
  const listFailed = !!session && !entries && !hasOwnSchema(session) && (!!session.databasesError || session.databases?.complete === false);

  useEffect(() => {
    if (!connected) return;
    for (const database of JSON.parse(openKey) as (string | null)[]) void loadSchema(sessionId, database);
  }, [connected, openKey, loadSchema, sessionId]);

  const tableRows = (database: string | null, schema: DbSchemaNode, table: DbTableNode, depth: number) => {
    const key = `t:${dbKey(database)}/${schema.name}.${table.name}`;
    const open = openTables.has(key);
    const ref = { schema: schema.name, table: table.name };
    return [
      <SchemaTreeRow
        key={key}
        depth={depth}
        expanded={table.columns.length ? open : undefined}
        icon={tableIcon(table)}
        iconColor={selected === key ? "var(--t-accent)" : undefined}
        label={table.name}
        selected={selected === key}
        onClick={() => { setSelected(key); setOpenTables((s) => toggled(s, key)); }}
        onDoubleClick={() => void openTable(sessionId, ref, "data", database)}
        onContextMenu={(e) => { setSelected(key); setMenuTarget({ table: ref, database }); menu.open(e); }}
      />,
      ...(open ? table.columns.map((c) => (
        <SchemaTreeRow
          key={`${key}.${c.name}`}
          depth={depth + 1}
          leaf
          icon={columnIcon(c)}
          iconColor={c.primary_key ? FOLDER_ICON_COLOR : undefined}
          label={c.name}
          trailing={<ColumnTypeTag column={c} />}
        />
      )) : []),
    ];
  };

  const folderRows = (database: string | null, schema: DbSchemaNode, depth: number) => tableGroups(schema, needle)
    .map((f) => ({ ...f, key: `f:${dbKey(database)}/${schema.name}:${f.kind}` }))
    .filter((f) => f.tables.length > 0 || (!needle && f.kind === "table"))
    .flatMap((f) => {
      const open = !!needle || !collapsed.has(f.key);
      return [
        <SchemaTreeRow
          key={f.key}
          depth={depth}
          expanded={open}
          icon="lucide:folder"
          iconColor={FOLDER_ICON_COLOR}
          label={t(f.labelKey)}
          trailing={<CountTag count={f.tables.length} />}
          onClick={() => setCollapsed((s) => toggled(s, f.key))}
        />,
        ...(open ? f.tables.flatMap((tb) => tableRows(database, schema, tb, depth + 1)) : []),
      ];
    });

  const schemaRows = (database: string | null, schema: DbSchemaNode, depth: number) => {
    const folders = folderRows(database, schema, depth + 1);
    if (needle && folders.length === 0) return [];
    const key = `s:${dbKey(database)}/${schema.name}`;
    const open = !collapsed.has(key);
    return [
      <SchemaTreeRow key={key} depth={depth} expanded={open} icon="lucide:layers" label={schema.name} onClick={() => setCollapsed((s) => toggled(s, key))} />,
      ...(open ? folders : []),
    ];
  };

  // A MySQL database is a single schema of the same name: its folders sit right under the database row.
  const treeRows = (database: string | null, tree: DbSchemaTree | null, depth: number, name?: string) => {
    const schemas = tree?.schemas ?? [];
    return !!session && SERVER_LEVEL.has(session.engine) && schemas.length === 1 && schemas[0].name === name
      ? folderRows(database, schemas[0], depth)
      : schemas.flatMap((schema) => schemaRows(database, schema, depth));
  };

  const databaseRows = (entry: DbEntry) => {
    const key = `d:${entry.name}`;
    const nested = treeRows(entry.database, treeOf(entry.database), 1, entry.name);
    if (needle && nested.length === 0) return [];
    const open = !!needle || expanded(entry);
    return [
      <SchemaTreeRow
        key={key}
        depth={0}
        expanded={open}
        icon={DATABASE_ICON}
        iconColor={entry.isDefault ? "var(--t-accent)" : undefined}
        label={entry.name}
        trailing={entry.isDefault ? <DefaultTag /> : undefined}
        onClick={() => setFlippedDatabases((s) => toggled(s, entry.name))}
        onContextMenu={(e) => { setMenuTarget({ entry }); menu.open(e); }}
      />,
      ...(open ? [
        <SchemaLoadState key={`${key}:state`} sessionId={sessionId} session={session} database={entry.database} className="pl-9 pr-3 py-2 text-xs" />,
        ...nested,
      ] : []),
    ];
  };

  const tableMenu = ({ table, database }: TableTarget): MenuContent => ({
    header: { title: table.table, subtitle: table.schema },
    items: [
      { label: t("database.export.openTable"), icon: "lucide:play", onClick: () => void openTable(sessionId, table, "data", database) },
      { label: t("database.table.showStructure"), icon: "lucide:list-tree", onClick: () => void openTable(sessionId, table, "structure", database) },
      { label: t("database.table.showDdl"), icon: "lucide:code", onClick: () => void openTable(sessionId, table, "ddl", database) },
      {
        label: t("database.export.table"),
        icon: "lucide:download",
        divider: true,
        children: menuItems(exportChoices(table, database)),
      },
    ],
  });

  const databaseMenu = (entry: DbEntry): MenuContent => ({
    header: { title: entry.name },
    items: [{ label: t("database.workspace.explorer.newQuery"), icon: "lucide:file-code", onClick: () => { addTab(sessionId, { database: entry.database }); } }],
  });

  return (
    <div className={`flex flex-col shrink-0 min-w-0 ${CARD_PANE}`} style={style}>
      <div className="flex flex-col gap-2.5 px-3 py-3 shrink-0 border-b border-b-(--t-border)">
        <div className="flex items-center gap-2.5 min-w-0">
          <ConnectionAvatar connection={connection} size={32} />
          <div className="flex flex-col min-w-0">
            <span className="text-sm font-bold truncate text-(--t-text-bright)">{connectionDisplayName(connection)}</span>
            <span className="text-xs truncate text-(--t-text-dim)">{databaseSubtitle(connection)}</span>
          </div>
          <div className="ml-auto shrink-0">
            <PanelHeaderIconButton
              icon="lucide:refresh-cw"
              title={t("database.workspace.explorer.refresh")}
              spin={loading}
              onClick={() => void reloadSchemas(sessionId, openDatabases)}
            />
          </div>
        </div>
        {(settings?.environment || settings?.read_only) && (
          <div className="flex items-center gap-1.5">
            {settings?.environment && <EnvironmentPill environment={settings.environment} className="px-1.5 py-0.5 rounded-md text-[0.6875rem] font-semibold" />}
            {settings?.read_only && <ReadOnlyBadge icon="lucide:lock" tip={t("database.form.readOnlyHint")} />}
          </div>
        )}
      </div>
      <div className="flex px-2 py-2 shrink-0 border-b border-b-(--t-border)">
        <FilterInput full value={filter} onChange={setFilter} placeholder={t("database.workspace.explorer.filter")} />
      </div>
      <div role="tree" aria-label={t("database.workspace.explorer.label")} className="flex-1 overflow-y-auto py-1">
        {entries ? entries.flatMap(databaseRows) : (
          <>
            {listFailed && (
              <LoadError className="px-3 py-2 text-xs" message={t("database.workspace.explorer.listFailed")} onRetry={() => void reloadSchemas(sessionId)} />
            )}
            <SchemaLoadState sessionId={sessionId} session={session} database={null} />
            {treeRows(null, treeOf(null), 0)}
          </>
        )}
      </div>
      {session && <TableExportStrip sessionId={sessionId} session={session} className="px-3 py-2 border-t border-t-(--t-border)" />}
      {menu.pos && menuTarget && (
        <ContextMenu pos={menu.pos} onClose={menu.close} {...("entry" in menuTarget ? databaseMenu(menuTarget.entry) : tableMenu(menuTarget))} />
      )}
    </div>
  );
}
