import { useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import type { DbSchemaNode, DbTableNode } from "@/services/database";
import { schemaOf, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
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
import { ColumnTypeTag, CountTag, SchemaTreeRow, columnIcon, tableGroups, tableIcon } from "./shared/SchemaTreeRow";
import { SchemaLoadState } from "./shared/SchemaLoadState";
import { TableExportStrip, menuItems, useTableExportChoices } from "./shared/ExportControls";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import type { TableRef } from "@/lib/database/sql";

export function SchemaExplorer({ sessionId, connection, connected, style }: {
  sessionId: string; connection: Connection; connected: boolean; style?: CSSProperties;
}) {
  const { t } = useTranslation();
  const session = useDbSession(sessionId);
  const openTable = useDatabaseStore((s) => s.openTable);
  const loadSchema = useDatabaseStore((s) => s.loadSchema);
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [openTables, setOpenTables] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const menu = useContextMenu();
  const [menuTable, setMenuTable] = useState<TableRef | null>(null);
  const exportChoices = useTableExportChoices(sessionId, session, connected);
  const ownSchema = session && schemaOf(session, null);
  const settings = connection.database;
  const needle = filter.trim().toLowerCase();

  const tableRows = (schema: DbSchemaNode, table: DbTableNode) => {
    const key = `t:${schema.name}.${table.name}`;
    const open = openTables.has(key);
    const ref = { schema: schema.name, table: table.name };
    return [
      <SchemaTreeRow
        key={key}
        depth={2}
        expanded={table.columns.length ? open : undefined}
        icon={tableIcon(table)}
        iconColor={selected === key ? "var(--t-accent)" : undefined}
        label={table.name}
        selected={selected === key}
        onClick={() => { setSelected(key); setOpenTables((s) => toggled(s, key)); }}
        onDoubleClick={() => void openTable(sessionId, ref)}
        onContextMenu={(e) => { setSelected(key); setMenuTable(ref); menu.open(e); }}
      />,
      ...(open ? table.columns.map((c) => (
        <SchemaTreeRow
          key={`${key}.${c.name}`}
          depth={3}
          leaf
          icon={columnIcon(c)}
          iconColor={c.primary_key ? FOLDER_ICON_COLOR : undefined}
          label={c.name}
          trailing={<ColumnTypeTag column={c} />}
        />
      )) : []),
    ];
  };

  const schemaRows = (schema: DbSchemaNode) => {
    const key = `s:${schema.name}`;
    const folders = tableGroups(schema, needle).map((f) => ({ ...f, key: `f:${schema.name}:${f.kind}` }))
      .filter((f) => f.tables.length > 0 || (!needle && f.kind === "table"));
    if (needle && folders.length === 0) return [];
    const open = !collapsed.has(key);
    return [
      <SchemaTreeRow key={key} depth={0} expanded={open} icon="lucide:layers" label={schema.name} onClick={() => setCollapsed((s) => toggled(s, key))} />,
      ...(open ? folders.flatMap((f) => {
        const folderOpen = !!needle || !collapsed.has(f.key);
        return [
          <SchemaTreeRow
            key={f.key}
            depth={1}
            expanded={folderOpen}
            icon="lucide:folder"
            iconColor={FOLDER_ICON_COLOR}
            label={t(f.labelKey)}
            trailing={<CountTag count={f.tables.length} />}
            onClick={() => setCollapsed((s) => toggled(s, f.key))}
          />,
          ...(folderOpen ? f.tables.flatMap((tb) => tableRows(schema, tb)) : []),
        ];
      }) : []),
    ];
  };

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
              spin={!!ownSchema?.loading}
              onClick={() => void loadSchema(sessionId, null, true)}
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
        <SchemaLoadState sessionId={sessionId} session={session} database={null} />
        {ownSchema?.tree?.schemas.flatMap(schemaRows)}
      </div>
      {session && <TableExportStrip sessionId={sessionId} session={session} className="px-3 py-2 border-t border-t-(--t-border)" />}
      {menu.pos && menuTable && (
        <ContextMenu
          pos={menu.pos}
          onClose={menu.close}
          header={{ title: menuTable.table, subtitle: menuTable.schema }}
          items={[
            { label: t("database.export.openTable"), icon: "lucide:play", onClick: () => void openTable(sessionId, menuTable) },
            { label: t("database.table.showStructure"), icon: "lucide:list-tree", onClick: () => void openTable(sessionId, menuTable, "structure") },
            { label: t("database.table.showDdl"), icon: "lucide:code", onClick: () => void openTable(sessionId, menuTable, "ddl") },
            {
              label: t("database.export.table"),
              icon: "lucide:download",
              divider: true,
              children: menuItems(exportChoices(menuTable, null)),
            },
          ]}
        />
      )}
    </div>
  );
}
