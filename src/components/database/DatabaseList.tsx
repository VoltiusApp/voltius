import { useState } from "react";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { BaseCard } from "@/components/shared/BaseCard";
import { CardActionButton } from "@/components/shared/CardActionButton";
import { EmptyState } from "@/components/shared/EmptyState";
import { SectionHeader } from "@/components/shared/SectionHeader";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { cardGridProps } from "@/components/shared/cardGrid";
import type { LayoutMode } from "@/components/shared/ToolbarViewControls";
import type { SavedConnection } from "@/lib/database/profiles";
import { Icon } from "@iconify/react";

export const engines = {
  postgresql: "PostgreSQL",
  sqlserver: "SQL Server",
  mysql: "MySQL",
  mariadb: "MariaDB",
  sqlite: "SQLite",
};

export function databaseKey(row: SavedConnection) {
  return JSON.stringify([row.scope, row.id]);
}

interface Props {
  rows: SavedConnection[] | null;
  scopeName: (scope: string) => string;
  busy: boolean;
  editing: SavedConnection | null;
  selected: string;
  select: (key: string) => void;
  search: string;
  onSearch: (text: string) => void;
  onNew: () => void;
  onEdit: (row: SavedConnection) => void;
  onOpen: (row: SavedConnection) => void;
  failed: boolean;
  onRetry: () => void;
  notice: string;
}

export function DatabaseList({
  rows,
  scopeName,
  busy,
  editing,
  selected,
  select,
  search,
  onSearch,
  onNew,
  onEdit,
  onOpen,
  failed,
  onRetry,
  notice,
}: Props) {
  const [layout, setLayout] = useState<LayoutMode>("list");
  const isList = layout === "list";
  const query = search.trim().toLocaleLowerCase();
  const entries = (rows ?? [])
    .map((row) => {
      const p = row.profile;
      const endpoint =
        p.engine === "sqlite"
          ? (row.sqliteFile ?? "")
          : `${p.user}@${p.host}:${p.port}`;
      return {
        row,
        key: databaseKey(row),
        engine: engines[p.engine],
        endpoint,
        scope: scopeName(row.scope),
      };
    })
    .filter(({ row, engine, endpoint, scope }) =>
      [row.name, row.profile.database, engine, endpoint, scope].some((s) =>
        s.toLocaleLowerCase().includes(query),
      ),
    );

  return (
    <>
      <div className="chrome-toolbar flex flex-wrap items-center gap-2 px-5 py-2.5">
        <label className="relative min-w-0">
          <Icon
            icon="lucide:filter"
            width={13}
            className="absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none text-(--t-text-dim)"
          />
          <input
            aria-label="Filter databases"
            placeholder="Filter databases"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            className="form-input pl-7 pr-3 h-8 w-40 max-w-full rounded-lg text-xs bg-(--t-bg-input) border border-(--t-border-hover) text-(--t-text-primary)"
          />
        </label>
        <div
          role="group"
          aria-label="Database view"
          className="flex items-center gap-0.5 p-0.5 rounded-lg bg-(--t-bg-base) border border-(--t-border)"
        >
          {(["grid", "list"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-label={mode === "list" ? "List view" : "Grid view"}
              title={mode === "list" ? "List view" : "Grid view"}
              aria-pressed={layout === mode}
              onClick={() => setLayout(mode)}
              className="px-2.5 py-1 rounded-md text-(--t-text-secondary) aria-pressed:bg-(--t-bg-elevated) aria-pressed:text-(--t-accent)"
            >
              <Icon
                icon={
                  mode === "grid" ? "lucide:layout-grid" : "lucide:layout-list"
                }
                width={16}
              />
            </button>
          ))}
        </div>
        <ToolbarButton
          data-db-new=""
          className="ml-auto"
          variant="accent"
          label="New Database"
          icon="lucide:plus"
          iconSize={16}
          disabled={busy || rows === null}
          onClick={onNew}
        />
      </div>
      <section
        aria-label="Saved database connections"
        aria-busy={rows === null && !failed}
        className="db-collection flex-1 min-h-0 overflow-y-auto px-9 pt-5 pb-9"
      >
        {notice && (
          <p role="status" className="mb-3 text-xs text-(--t-text-secondary)">
            {notice}
          </p>
        )}
        {failed ? (
          <EmptyState
            icon="lucide:database"
            title="Could not load databases"
            action={{
              label: "Retry",
              icon: "lucide:refresh-cw",
              onClick: onRetry,
            }}
          />
        ) : rows === null ? (
          <p role="status" className="text-sm text-(--t-text-dim)">
            Loading databases…
          </p>
        ) : rows.length === 0 ? (
          <EmptyState
            icon="lucide:database"
            title="No saved databases"
            body="Add your first database connection to this vault."
          />
        ) : (
          <>
            <SectionHeader label="Databases" count={entries.length} />
            {entries.length === 0 ? (
              <p role="status" className="text-sm text-(--t-text-dim)">
                No databases match your filter.
              </p>
            ) : (
              <div {...cardGridProps(layout, "wide", "db-cards")}>
                {entries.map(({ row, key, engine, endpoint, scope }) => (
                  <BaseCard
                    key={key}
                    isList={isList}
                    glass={!isList}
                    isSelected={key === selected}
                    isEditing={!!editing && key === databaseKey(editing)}
                    className={isList ? "db-list-card" : "db-grid-card"}
                    onClick={() => {
                      if (!busy) select(key);
                    }}
                    onDoubleClick={() => {
                      if (!busy) onOpen(row);
                    }}
                  >
                    <AvatarTile
                      icon="lucide:database"
                      size={isList ? 28 : 32}
                      className="rounded-lg"
                      iconClassName="text-(--t-accent)"
                    />
                    <div className="db-card-name min-w-0">
                      <p
                        title={row.name}
                        className="truncate text-sm font-bold text-(--t-text-bright)"
                      >
                        {row.name}
                      </p>
                      <span className="text-xs text-(--t-text-dim)">
                        {engine}
                        {row.profile.engine !== "sqlite" &&
                          row.profile.disableTls &&
                          " · No TLS"}
                      </span>
                    </div>
                    <div className="db-card-target min-w-0">
                      <p
                        title={endpoint}
                        className="truncate text-xs text-(--t-text-secondary)"
                      >
                        {endpoint}
                      </p>
                      <p className="truncate text-xs text-(--t-text-dim)">
                        {row.profile.engine === "sqlite"
                          ? scope
                          : [row.profile.database, scope]
                              .filter(Boolean)
                              .join(" · ")}
                      </p>
                    </div>
                    <div className="db-card-actions flex gap-1">
                      <CardActionButton
                        icon="lucide:pencil"
                        title={"Edit " + row.name}
                        reveal={false}
                        disabled={busy}
                        onClick={() => onEdit(row)}
                      />
                      <button
                        type="button"
                        data-db-open={key}
                        aria-label={"Open " + row.name}
                        title={"Open " + row.name}
                        disabled={busy}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(row);
                        }}
                        className="flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-medium text-(--t-accent) hover:bg-(--t-bg-elevated) disabled:opacity-40"
                      >
                        <Icon icon="lucide:plug" width={16} />
                        Open
                      </button>
                    </div>
                  </BaseCard>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
