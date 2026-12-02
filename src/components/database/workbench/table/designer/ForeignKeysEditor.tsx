// Foreign key editor of the table designer. Target schema, table and columns
// come from the catalog (cached per session); a self-reference of a table that
// does not exist yet offers the draft's own columns.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseEngine, TableDetails } from "@/lib/database/types";
import { useObjects, useSchemas, useTableDetails } from "@/stores/databaseCatalogStore";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { ToolButton } from "../../results/ToolButton";
import { SectionHeader, denseInputClass } from "../TableUi";
import { foreignKeyStatus } from "./designChecks";
import { addForeignKey, dropForeignKey, updateForeignKey } from "./designEdits";
import type { DesignDraft, DraftForeignKey } from "./designModel";
import { DropToggle, StatusMark, rowClass } from "./DesignerParts";
import { columnOptions } from "./IndexesEditor";
import { PickList, type PickOption } from "./PickList";

/** Referential actions each engine accepts ("" = engine default). */
export function referentialActions(engine: DatabaseEngine): string[] {
  if (engine === "sqlserver") return ["", "NO ACTION", "CASCADE", "SET NULL", "SET DEFAULT"];
  if (engine === "mysql" || engine === "mariadb") return ["", "RESTRICT", "CASCADE", "SET NULL", "NO ACTION"];
  return ["", "NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"];
}

interface Props {
  session: WorkbenchSession;
  schema: string;
  draft: DesignDraft;
  original: TableDetails | null;
  onChange: (draft: DesignDraft) => void;
}

export function ForeignKeysEditor({ session, schema, draft, original, onChange }: Props) {
  const { t } = useTranslation();
  const h = (key: string) => t("database.table.design.foreignKeys." + key);
  return (
    <section aria-label={h("title")}>
      <SectionHeader
        title={h("title")}
        icon="lucide:link"
        count={draft.foreignKeys.filter((f) => !f.dropped).length}
        actions={<ToolButton icon="lucide:plus" label={h("add")} text={h("add")} onClick={() => onChange(addForeignKey(draft, schema))} />}
      />
      {!draft.foreignKeys.length && <p className="px-3 py-2 text-xs text-(--t-text-dim)">{h("empty")}</p>}
      <div className="flex flex-col px-2 py-1 gap-1">
        {draft.foreignKeys.map((fk) => (
          <ForeignKeyRow
            key={fk.key}
            session={session}
            schema={schema}
            fk={fk}
            draft={draft}
            original={original}
            onPatch={(patch) => onChange(updateForeignKey(draft, fk.key, patch))}
            onDrop={() => onChange(dropForeignKey(draft, fk.key))}
          />
        ))}
      </div>
    </section>
  );
}

function ForeignKeyRow({ session, schema, fk, draft, original, onPatch, onDrop }: {
  session: WorkbenchSession;
  schema: string;
  fk: DraftForeignKey;
  draft: DesignDraft;
  original: TableDetails | null;
  onPatch: (patch: Partial<DraftForeignKey>) => void;
  onDrop: () => void;
}) {
  const { t } = useTranslation();
  const h = (key: string, params?: Record<string, unknown>) => t("database.table.design.foreignKeys." + key, params);
  const label = fk.name || h("unnamed");
  const selfReference = fk.refSchema === schema && fk.refTable !== "" && fk.refTable === draft.name.trim();
  const schemas = useSchemas(session);
  const tables = useObjects(session, fk.refSchema || null, "table");
  const target = useTableDetails(
    session,
    fk.refTable && !(selfReference && original === null) ? { schema: fk.refSchema, name: fk.refTable, kind: "table" } : null,
  );
  const schemaOptions = useMemo<PickOption[]>(() => (schemas.data ?? []).map((s) => ({ value: s.name, label: s.name })), [schemas.data]);
  const tableOptions = useMemo<PickOption[]>(() => (tables.data ?? []).map((o) => ({ value: o.name, label: o.name })), [tables.data]);
  const refOptions = useMemo<PickOption[]>(
    () =>
      selfReference && original === null
        ? columnOptions(draft).map((o) => ({ ...o, value: o.label }))
        : (target.data?.columns ?? []).map((c) => ({ value: c.name, label: c.name, hint: c.type })),
    [selfReference, original, draft, target.data],
  );
  const rules = referentialActions(session.engine).map((r) => ({ value: r, label: r || h("defaultRule") }));
  const status = foreignKeyStatus(original, fk);
  const disabled = fk.dropped;

  return (
    <div role="group" aria-label={label} className={`grid grid-cols-[4px_minmax(9rem,1fr)_minmax(9rem,1.2fr)_auto_minmax(7rem,0.8fr)_minmax(9rem,1.2fr)_minmax(9rem,1.2fr)_2.5rem] items-center gap-1.5 min-h-8 py-0.5 ${rowClass(fk.dropped)}`}>
      <StatusMark status={status} />
      <input value={fk.name} disabled={disabled} onChange={(e) => onPatch({ name: e.target.value })} aria-label={h("nameOf", { fk: label })} spellCheck={false} className={denseInputClass + " font-mono"} />
      <PickList multiple options={columnOptions(draft)} value={fk.columns} disabled={disabled} onChange={(columns) => onPatch({ columns })} placeholder={h("columns")} ariaLabel={h("columnsOf", { fk: label })} />
      <span aria-hidden className="text-xs text-(--t-text-dim)">→</span>
      <PickList options={schemaOptions} value={fk.refSchema ? [fk.refSchema] : []} disabled={disabled} loading={schemas.status === "loading"} onChange={([refSchema]) => onPatch({ refSchema, refTable: "", refColumns: [] })} placeholder={h("schema")} ariaLabel={h("schemaOf", { fk: label })} />
      <PickList options={tableOptions} value={fk.refTable ? [fk.refTable] : []} disabled={disabled || !fk.refSchema} loading={tables.status === "loading"} onChange={([refTable]) => onPatch({ refTable, refColumns: [] })} placeholder={h("table")} ariaLabel={h("tableOf", { fk: label })} />
      <PickList multiple options={refOptions} value={fk.refColumns} disabled={disabled || !fk.refTable} loading={target.status === "loading"} onChange={(refColumns) => onPatch({ refColumns })} placeholder={h("refColumns")} ariaLabel={h("refColumnsOf", { fk: label })} />
      <span className="flex justify-end row-span-2">
        <DropToggle dropped={fk.dropped} dropLabel={h("dropOf", { fk: label })} restoreLabel={h("restoreOf", { fk: label })} onDrop={onDrop} onRestore={() => onPatch({ dropped: false })} />
      </span>
      <span />
      <span className="col-span-4 flex items-center gap-1.5 text-[11px] text-(--t-text-dim)">
        {h("onDelete")}
        <span className="w-32"><PickList options={rules} value={[fk.onDelete]} disabled={disabled} onChange={([onDelete]) => onPatch({ onDelete })} placeholder={h("defaultRule")} ariaLabel={h("onDeleteOf", { fk: label })} /></span>
        {h("onUpdate")}
        <span className="w-32"><PickList options={rules} value={[fk.onUpdate]} disabled={disabled} onChange={([onUpdate]) => onPatch({ onUpdate })} placeholder={h("defaultRule")} ariaLabel={h("onUpdateOf", { fk: label })} /></span>
      </span>
      {target.error && <span role="alert" className="col-span-2 text-[11px] text-(--t-status-error) truncate" title={target.error}>{target.error}</span>}
    </div>
  );
}
