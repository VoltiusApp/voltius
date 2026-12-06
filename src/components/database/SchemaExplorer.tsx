import { useEffect, useState, type ComponentProps, type CSSProperties, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import type { DbSchemaNode, DbSchemaTree, DbTableNode } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { SERVER_LEVEL, dbKey, schemaOf, tableDetailsKey, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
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
import { ColumnTypeTag, CountTag, DATABASE_ICON, DefaultTag, DetailTag, SchemaTreeRow, columnIcon } from "./shared/SchemaTreeRow";
import {
  objectDetail, objectIcon, objectId, objectLabel, objectMatches, schemaFolders, tableFolders, tableIcon, tableObjectKey, tableTriggers,
  type SchemaObject,
} from "@/lib/database/schemaObjects";
import { objectPlace, savedObjectText, type SavedObject } from "@/lib/database/savedObjects";
import { approxRows } from "@/lib/database/formatRows";
import { formatNumber } from "@/utils/localeFormat";
import { DatabaseListError, SchemaLoadState } from "./shared/SchemaLoadState";
import { useLoadSchemas } from "./shared/useLoadSchemas";
import { TableExportStrip, menuItems, useTableExportChoices } from "./shared/ExportControls";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import type { TableRef } from "@/lib/database/sql";
import { useObjectChoices } from "./shared/useObjectChoices";
import { useSavedObjects } from "./shared/useSavedObjects";
import { useToolChoices, type DatabaseTarget, type SchemaTarget, type TableTarget as TableAt } from "./tools/useToolChoices";
import { databaseEntries, type DbEntry } from "./shared/databaseEntries";

type TableTarget = TableAt & { kind: DbTableNode["kind"] };
type ObjectTarget = { object: SchemaObject; database: string | null };
type SavedTarget = { saved: SavedObject };
type RowTarget = TableTarget | ObjectTarget | SavedTarget;
type MenuTarget = RowTarget | { entry: DbEntry } | SchemaTarget;
type MenuContent = Pick<ComponentProps<typeof ContextMenu>, "header" | "items">;

const detailTag = (text: string | null) => (text ? <DetailTag text={text} /> : undefined);
const rowTitle = (label: string, detail: string | null) => (detail ? `${label} — ${detail}` : label);

export function SchemaExplorer({ sessionId, connection, connected, style }: {
  sessionId: string; connection: Connection; connected: boolean; style?: CSSProperties;
}) {
  const { t } = useTranslation();
  const session = useDbSession(sessionId);
  const openTable = useDatabaseStore((s) => s.openTable);
  const loadTableDetails = useDatabaseStore((s) => s.loadTableDetails);
  const reloadSchemas = useDatabaseStore((s) => s.reloadSchemas);
  const addTab = useDatabaseStore((s) => s.addTab);
  const toolsMenu = useContextMenu();
  const [filter, setFilter] = useState("");
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const menu = useContextMenu();
  const [menuTarget, setMenuTarget] = useState<MenuTarget | null>(null);
  const exportChoices = useTableExportChoices(sessionId, session, connected);
  const { openTableChoice, objectChoices, showDefinition, pinChoice, savedChoices, openSaved } = useObjectChoices(sessionId, connected);
  const saved = useSavedObjects(sessionId);
  const entries = session ? databaseEntries(session.engine, session.databases) : null;
  const treeOf = (database: string | null) => (session ? schemaOf(session, database).tree : null);
  const loading = !!session && Object.values(session.schemas).some((schema) => schema.loading);
  const settings = connection.database;
  const needle = filter.trim().toLowerCase();
  const isOpen = (key: string, byDefault: boolean) => byDefault !== flipped.has(key);
  const flip = (key: string) => setFlipped((s) => toggled(s, key));
  const expanded = (entry: DbEntry) => isOpen(`d:${entry.name}`, entry.isDefault);
  const openDatabases = entries?.filter(expanded).map((e) => e.database) ?? [];
  useLoadSchemas(sessionId, connected, openDatabases);
  const unloaded: TableAt[] = [];

  const rowHandlers = (key: string, target: RowTarget) => ({
    selected: selected === key,
    onClick: () => setSelected(key),
    onDoubleClick: () => {
      if ("saved" in target) openSaved(target.saved);
      else if ("object" in target) showDefinition(target.object, target.database);
      else void openTable(sessionId, target.table, "data", target.database);
    },
    onContextMenu: (e: MouseEvent) => { setSelected(key); setMenuTarget(target); menu.open(e); },
  });

  const folderRow = (key: string, depth: number, open: boolean, label: string, count: number) => (
    <SchemaTreeRow
      key={key}
      depth={depth}
      expanded={open}
      icon="lucide:folder"
      iconColor={FOLDER_ICON_COLOR}
      label={label}
      trailing={<CountTag count={count} />}
      onClick={() => flip(key)}
    />
  );

  const detailRows = (parent: string, database: string | null, schema: DbSchemaNode, ref: TableRef, depth: number) => {
    const state = session && session.tableDetails[tableDetailsKey(session, database, ref)];
    if (!state && connected) unloaded.push({ table: ref, database });
    if (state?.error) {
      const message = describeError(state.error, t);
      return [
        <SchemaTreeRow
          key={`${parent}:error`}
          depth={depth}
          icon="lucide:circle-alert"
          iconColor="var(--t-status-error)"
          label={message}
          title={rowTitle(message, t("common.action.retry"))}
          muted
          trailing={detailTag(t("common.action.retry"))}
          onClick={() => void loadTableDetails(sessionId, database, ref)}
        />,
      ];
    }
    if (!state?.details) {
      return state?.loading || connected
        ? [<SchemaTreeRow key={`${parent}:loading`} depth={depth} leaf="column" muted icon="lucide:loader-circle" label={t("database.workspace.explorer.loadingDetails")} />]
        : [];
    }
    return tableFolders(state.details, tableTriggers(schema, ref.table)).flatMap((f) => {
      const key = `${parent}:${f.kind}`;
      const open = isOpen(key, false);
      return [
        folderRow(key, depth, open, t(f.labelKey), f.items.length),
        ...(open ? f.items.map((item) => {
          const itemKey = `${key}:${item.key}`;
          const label = item.label ?? t("database.table.unnamed");
          const target: RowTarget | null = item.references
            ? { table: item.references, database, kind: "table" }
            : item.trigger ? { object: { kind: "trigger", schema: schema.name, node: item.trigger }, database } : null;
          return (
            <SchemaTreeRow
              key={itemKey}
              depth={depth + 1}
              leaf="object"
              icon={item.icon}
              iconColor={item.iconColor}
              label={label}
              title={rowTitle(label, item.detail)}
              muted={item.label === null}
              trailing={detailTag(item.detail)}
              {...(target ? rowHandlers(itemKey, target) : {})}
            />
          );
        }) : []),
      ];
    });
  };
  const toolChoices = useToolChoices(sessionId, session, !!settings?.read_only, connected, false);
  const toolItems = (target?: TableAt | SchemaTarget | DatabaseTarget) => menuItems(toolChoices(target));
  const targetToolItems = (target: TableAt | DatabaseTarget) => toolItems(target).map((item, i) => ({ ...item, divider: i === 0 || item.divider }));

  const tableRows = (database: string | null, schema: DbSchemaNode, table: DbTableNode, depth: number) => {
    const key = `t:${dbKey(database)}/${schema.name}.${table.name}`;
    const open = isOpen(key, false);
    const ref = { schema: schema.name, table: table.name };
    const estimate = approxRows(table.rows, t);
    return [
      <SchemaTreeRow
        key={key}
        depth={depth}
        expanded={open}
        icon={tableIcon(table)}
        iconColor={selected === key ? "var(--t-accent)" : undefined}
        label={table.name}
        title={table.rows === null ? undefined : rowTitle(table.name, t("database.workspace.explorer.rowsEstimate", { count: table.rows, n: formatNumber(table.rows) }))}
        trailing={estimate ? <CountTag count={estimate} /> : undefined}
        {...rowHandlers(key, { table: ref, database, kind: table.kind })}
        onClick={() => {
          setSelected(key);
          flip(key);
          if (!open) void loadTableDetails(sessionId, database, ref);
        }}
      />,
      ...(open ? [
        ...table.columns.map((c) => (
          <SchemaTreeRow
            key={`${key}.${c.name}`}
            depth={depth + 1}
            leaf="column"
            icon={columnIcon(c)}
            iconColor={c.primary_key ? FOLDER_ICON_COLOR : undefined}
            label={c.name}
            trailing={<ColumnTypeTag column={c} />}
          />
        )),
        ...detailRows(key, database, schema, ref, depth + 1),
      ] : []),
    ];
  };

  const leafRow = (key: string, depth: number, object: SchemaObject, target: RowTarget, detail: string | null, tip: string | null, muted = false) => {
    const label = objectLabel(object);
    return (
      <SchemaTreeRow
        key={key}
        depth={depth}
        leaf="object"
        icon={objectIcon(object)}
        label={label}
        title={rowTitle(label, tip)}
        muted={muted}
        trailing={detailTag(detail)}
        {...rowHandlers(key, target)}
      />
    );
  };

  const objectRow = (database: string | null, object: SchemaObject, depth: number) =>
    leafRow(`o:${dbKey(database)}/${objectId(object)}`, depth, object, { object, database }, objectDetail(object), objectDetail(object, true));

  const folderRows = (database: string | null, schema: DbSchemaNode, depth: number) => schemaFolders(schema, needle).flatMap((f) => {
    const key = `f:${dbKey(database)}/${schema.name}:${f.kind}`;
    const open = !!needle || isOpen(key, f.defaultOpen);
    return [
      folderRow(key, depth, open, t(f.labelKey), f.items.length),
      ...(open
        ? f.items.flatMap((o) => (o.kind === "table" || o.kind === "view" ? tableRows(database, schema, o.node, depth + 1) : [objectRow(database, o, depth + 1)]))
        : []),
    ];
  });

  const schemaRows = (database: string | null, schema: DbSchemaNode, depth: number) => {
    if (needle && schemaFolders(schema, needle).length === 0) return [];
    const key = `s:${dbKey(database)}/${schema.name}`;
    const open = isOpen(key, true);
    return [
      <SchemaTreeRow
        key={key}
        depth={depth}
        expanded={open}
        icon="lucide:layers"
        label={schema.name}
        onClick={() => flip(key)}
        onContextMenu={(e) => { setMenuTarget({ database, schema: schema.name }); menu.open(e); }}
      />,
      ...(open ? folderRows(database, schema, depth + 1) : []),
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
    const open = !!needle || expanded(entry);
    const nested = open ? treeRows(entry.database, treeOf(entry.database), 1, entry.name) : [];
    if (needle && nested.length === 0) return [];
    return [
      <SchemaTreeRow
        key={key}
        depth={0}
        expanded={open}
        icon={DATABASE_ICON}
        iconColor={entry.isDefault ? "var(--t-accent)" : undefined}
        label={entry.name}
        trailing={entry.isDefault ? <DefaultTag /> : undefined}
        onClick={() => flip(key)}
        onContextMenu={(e) => { setMenuTarget({ entry }); menu.open(e); }}
      />,
      ...(open ? [
        <SchemaLoadState key={`${key}:state`} sessionId={sessionId} session={session} database={entry.database} className="pl-9 pr-3 py-2 text-xs" />,
        ...nested,
      ] : []),
    ];
  };

  const savedRow = (folder: string, item: SavedObject) => {
    const { note, place, line } = savedObjectText(session, item, t);
    const key = `${folder}:${JSON.stringify(item.key)}`;
    return leafRow(key, 1, item.object, { saved: item }, note ?? place, line, !!note);
  };

  const savedRows = (kind: "pinned" | "recent") => {
    const items = saved[kind].filter((o) => !needle || objectMatches(o.object, needle));
    if (items.length === 0) return [];
    const key = `p:${kind}`;
    const open = !!needle || isOpen(key, true);
    return [folderRow(key, 0, open, t(`database.workspace.explorer.${kind}`), items.length), ...(open ? items.map((o) => savedRow(key, o)) : [])];
  };

  const rows = entries ? entries.flatMap(databaseRows) : treeRows(null, treeOf(null), 0);
  const unloadedKey = JSON.stringify(unloaded);
  useEffect(() => {
    for (const { table, database } of JSON.parse(unloadedKey) as TableAt[]) void loadTableDetails(sessionId, database, table);
  }, [loadTableDetails, sessionId, unloadedKey]);

  const tableMenu = ({ table, database, kind }: TableTarget): MenuContent => ({
    header: { title: table.table, subtitle: table.schema },
    items: [
      ...menuItems([openTableChoice(table, database, kind), pinChoice(tableObjectKey(table, kind, database))]),
      { label: t("database.table.showStructure"), icon: "lucide:list-tree", onClick: () => void openTable(sessionId, table, "structure", database) },
      { label: t("database.table.showDdl"), icon: "lucide:code", onClick: () => void openTable(sessionId, table, "ddl", database) },
      {
        label: t("database.export.table"),
        icon: "lucide:download",
        divider: true,
        children: menuItems(exportChoices(table, database)),
      },
      ...targetToolItems({ table, database }),
    ],
  });

  const objectMenu = ({ object, database }: ObjectTarget): MenuContent => ({
    header: { title: objectLabel(object), subtitle: object.schema },
    items: menuItems(objectChoices(object, database)),
  });

  const databaseMenu = (entry: DbEntry): MenuContent => ({
    header: { title: entry.name },
    items: [
      { label: t("database.workspace.explorer.newQuery"), icon: "lucide:file-code", onClick: () => { addTab(sessionId, { database: entry.database }); } },
      ...targetToolItems({ database: entry.database }),
    ],
  });

  const schemaMenu = (target: SchemaTarget): MenuContent => ({ header: { title: target.schema }, items: toolItems(target) });

  const savedMenu = (item: SavedObject): MenuContent => ({
    header: { title: objectLabel(item.object), subtitle: objectPlace(session, item.key) },
    items: menuItems(savedChoices(item)),
  });

  const menuContent = (target: MenuTarget): MenuContent =>
    "entry" in target ? databaseMenu(target.entry)
      : "saved" in target ? savedMenu(target.saved)
        : "object" in target ? objectMenu(target)
          : "table" in target ? tableMenu(target) : schemaMenu(target);

  return (
    <div className={`flex flex-col shrink-0 min-w-0 ${CARD_PANE}`} style={style}>
      <div className="flex flex-col gap-2.5 px-3 py-3 shrink-0 border-b border-b-(--t-border)">
        <div className="flex items-center gap-2.5 min-w-0">
          <ConnectionAvatar connection={connection} size={32} />
          <div className="flex flex-col min-w-0">
            <span className="text-sm font-bold truncate text-(--t-text-bright)">{connectionDisplayName(connection)}</span>
            <span className="text-xs truncate text-(--t-text-dim)">{databaseSubtitle(connection)}</span>
          </div>
          <div className="ml-auto shrink-0 flex items-center">
            <PanelHeaderIconButton icon="lucide:wrench" title={t("database.tools.menu")} onClick={(e) => toolsMenu.openAt(e.currentTarget.getBoundingClientRect())} />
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
        {savedRows("pinned")}
        {savedRows("recent")}
        {entries ? rows : (
          <>
            {session && <DatabaseListError sessionId={sessionId} session={session} className="px-3 py-2 text-xs" />}
            <SchemaLoadState sessionId={sessionId} session={session} database={null} />
            {rows}
          </>
        )}
      </div>
      {session && <TableExportStrip sessionId={sessionId} session={session} className="px-3 py-2 border-t border-t-(--t-border)" />}
      {menu.pos && menuTarget && (
        <ContextMenu pos={menu.pos} onClose={menu.close} {...menuContent(menuTarget)} />
      )}
      {toolsMenu.pos && <ContextMenu pos={toolsMenu.pos} onClose={toolsMenu.close} items={toolItems()} />}
    </div>
  );
}
