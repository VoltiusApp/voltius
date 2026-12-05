import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbConstraintDetail, DbIncomingKey, DbTableDetails } from "@/services/database";
import { SERVER_LEVEL, activeTab, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { tableLabel, type TableRef } from "@/lib/database/sql";
import { formatNumber } from "@/utils/localeFormat";
import { DetailSection, ReloadButton, detailsScroll, type Item, type Layout, type Section } from "./detailSections";
import { tabShowsView } from "./tableViews";

/** `key.columns` reference `key.references.columns`, whichever side this table is on. */
interface Relation { other: TableRef; key: DbConstraintDetail }

const outgoing = (details: DbTableDetails): Relation[] =>
  details.constraints.flatMap((key) =>
    key.kind === "foreign_key" && key.references ? [{ other: { schema: key.references.schema, table: key.references.table }, key }] : []);

const incoming = (references: DbIncomingKey[]): Relation[] => references.map(({ schema, table, key }) => ({ other: { schema, table }, key }));

const rules = (t: TFunction, { references }: DbConstraintDetail): string[] => [
  references?.on_delete && t("database.table.relations.onDelete", { rule: references.on_delete }),
  references?.on_update && t("database.table.relations.onUpdate", { rule: references.on_update }),
].filter((f): f is string => !!f);

export function relationsSummary(t: TFunction, details: DbTableDetails, references: DbIncomingKey[] | null): string {
  return t("database.table.relations.summary", {
    references: formatNumber(outgoing(details).length),
    referencedBy: references ? formatNumber(references.length) : "…",
  });
}

function Note({ text }: { text: string }) {
  return <p className="flex flex-1 items-center justify-center px-6 py-8 text-center text-sm text-(--t-text-secondary)">{text}</p>;
}

export function RelationsView({ sessionId, session, layout }: { sessionId: string; session: DbSessionState; layout: Layout }) {
  const { t } = useTranslation();
  const openTable = useDatabaseStore((s) => s.openTable);
  const tab = activeTab(session);
  const { details, references, referencesError, detailsLoading, table } = tab;
  if (!details || !table) return null;
  if (tabShowsView(session)) return <Note text={t("database.table.relations.viewHasNone")} />;

  const label = (other: TableRef) => (other.schema === table.schema ? other.table : tableLabel(session.engine, other));
  const databaseOf = (other: TableRef) => (SERVER_LEVEL.has(session.engine) && other.schema !== table.schema ? other.schema : tab.database);
  const items = (relations: Relation[], icon: string): Item[] => relations.map(({ other, key }, n) => ({
    key: `${other.schema}.${other.table}#${key.name ?? n}`,
    icon,
    name: label(other),
    detail: `${key.columns.join(", ")} → ${key.references?.columns.join(", ") ?? ""}`,
    flags: rules(t, key),
    note: key.name,
    onOpen: () => void openTable(sessionId, other, "data", databaseOf(other)),
  }));
  const head = (key: string) => t(`database.table.head.${key}`);
  const heads: Section["heads"] = [head("table"), head("columns"), head("rules"), head("constraint")];
  const sections: Section[] = [
    { key: "references", heads, items: items(outgoing(details), "lucide:arrow-up-right") },
    { key: "referencedBy", heads, items: references ? items(incoming(references), "lucide:arrow-down-left") : [] },
  ];
  const shown = sections.filter((s) => s.items.length > 0);
  if (references && shown.length === 0) return <Note text={t("database.table.relations.none")} />;

  return (
    <div data-db-relations-view className={detailsScroll(layout)}>
      {shown.map((s) => <DetailSection key={s.key} layout={layout} section={s} label={t(`database.table.relations.${s.key}`)} />)}
      {!references && detailsLoading && (
        <div role="status" className="flex items-center gap-2 px-4 pt-4 text-sm text-(--t-text-secondary)">
          <Icon icon="lucide:loader-circle" width={16} className="animate-spin text-(--t-accent)" />
          {t("database.table.relations.loading")}
        </div>
      )}
      {!references && !detailsLoading && !referencesError && (
        <div className="flex px-4 pt-4">
          <ReloadButton sessionId={sessionId} />
        </div>
      )}
    </div>
  );
}
