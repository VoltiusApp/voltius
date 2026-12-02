// Pickers for "another open connection", a schema of a session and a table of
// a schema. Used by the diff tools and copy-table.
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { FormSelect, type FormSelectOption } from "@/components/shared/FormSelect";
import { useObjects, useSchemas } from "@/stores/databaseCatalogStore";
import { useDatabaseWorkbench, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import type { DbObject } from "@/lib/database/types";

type CatalogSession = Pick<WorkbenchSession, "id" | "engine" | "database">;

export function sessionLabel(session: Pick<WorkbenchSession, "name" | "database">): string {
  return session.database && session.database !== session.name
    ? `${session.name} · ${session.database}`
    : session.name;
}

export function SessionPicker({
  value, onChange, currentId, ariaLabel,
}: {
  value: string;
  onChange: (sessionId: string) => void;
  /** The tool's own session; listed last and marked. */
  currentId: string;
  ariaLabel: string;
}) {
  const { t } = useTranslation();
  const sessions = useDatabaseWorkbench((s) => s.sessions);
  const others = sessions.filter((s) => s.id !== currentId);
  const current = sessions.find((s) => s.id === currentId);
  const options: FormSelectOption[] = [
    ...others.map((s) => ({
      value: s.id,
      label: `${sessionLabel(s)} — ${t(`database.shared.engines.${s.engine}`)}`,
    })),
    ...(current
      ? [{ value: current.id, label: t("database.tools.common.thisConnection", { name: sessionLabel(current) }) }]
      : []),
  ];
  return (
    <FormSelect
      value={value}
      options={options}
      onChange={onChange}
      ariaLabel={ariaLabel}
      className="min-w-[14rem]"
    />
  );
}

/** Schema select that picks the session's default schema when `value` is empty. */
export function SchemaSelect({
  session, value, onChange, ariaLabel,
}: {
  session: CatalogSession;
  value: string;
  onChange: (schema: string) => void;
  ariaLabel: string;
}) {
  const { t } = useTranslation();
  const schemas = useSchemas(session);
  const list = schemas.data ?? [];
  const fallback = (list.find((s) => s.isDefault) ?? list[0])?.name;
  useEffect(() => {
    if (!value && fallback) onChange(fallback);
  }, [value, fallback, onChange]);
  const options: FormSelectOption[] = list.length
    ? list.map((s) => ({ value: s.name, label: s.name }))
    : [{ value, label: schemas.status === "loading" ? t("database.shared.loading") : value || "—" }];
  return (
    <FormSelect
      value={value}
      options={options}
      onChange={onChange}
      ariaLabel={ariaLabel}
      disabled={!list.length}
      className="min-w-[10rem]"
    />
  );
}

/** Tables (and optionally views) of one schema, cached through the catalog store. */
export function useSchemaTables(session: CatalogSession, schema: string | null, includeViews = false) {
  const tables = useObjects(session, schema, "table");
  const views = useObjects(session, includeViews ? schema : null, "view");
  const objects: DbObject[] = [...(tables.data ?? []), ...(views.data ?? [])];
  const status = tables.status === "loading" || views.status === "loading" ? "loading" : tables.status;
  return { objects, status, error: tables.error ?? views.error };
}

export function TableSelect({
  session, schema, value, onChange, ariaLabel, includeViews = false, extraOptions = [],
}: {
  session: CatalogSession;
  schema: string | null;
  value: string;
  onChange: (name: string) => void;
  ariaLabel: string;
  includeViews?: boolean;
  /** Options listed before the tables, e.g. "Create new table". */
  extraOptions?: FormSelectOption[];
}) {
  const { t } = useTranslation();
  const { objects, status } = useSchemaTables(session, schema, includeViews);
  const options: FormSelectOption[] = [
    ...extraOptions,
    ...objects.map((o) => ({ value: o.name, label: o.kind === "table" ? o.name : `${o.name} (${t(`database.shared.objectKind.${o.kind}`)})` })),
  ];
  if (!options.length)
    options.push({ value: "", label: status === "loading" ? t("database.shared.loading") : t("database.tools.common.noTables") });
  return (
    <FormSelect
      value={value}
      options={options}
      onChange={onChange}
      ariaLabel={ariaLabel}
      disabled={!schema}
      className="min-w-[12rem]"
    />
  );
}
