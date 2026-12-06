import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { droppedData, scriptable } from "@/lib/database/diffModel";
import { dumpFileName } from "@/lib/database/dumpModel";
import { pickedOf, useDatabaseSchemaDiffStore, useSchemaDiffState } from "@/stores/databaseSchemaDiffStore";
import { formatNumber } from "@/utils/localeFormat";
import { EmptyNote } from "../../shared/ResultStates";
import { useProductionConfirm } from "../../shared/useProductionConfirm";
import { ToolLayout } from "../shared/ToolFrame";
import { ToolProgress } from "../shared/ToolOutcome";
import type { ToolViewProps } from "../ToolTabView";
import { DiffFooter } from "./DiffFooter";
import { DiffSidesSection } from "./DiffSides";
import { noSqlText } from "./diffText";
import { SchemaDiffEntries } from "./SchemaDiffEntries";
import { useDiffSides } from "./useDiffSides";

export function SchemaDiffTool(props: ToolViewProps) {
  const { sessionId, tab, layout } = props;
  const { t } = useTranslation();
  const state = useSchemaDiffState(tab.id);
  const actions = useDatabaseSchemaDiffStore.getState();
  const view = useDiffSides(props, state);
  const { source, target, ends, busy } = view;
  const mobile = layout === "mobile";
  const running = state.phase === "running";
  const blocked = view.blocked();

  const compare = () => {
    if (!ends || !source || !target) return;
    void actions.compare(sessionId, tab.id, tab.database, { ...ends, sourceSchema: source.schema?.value || null, targetSchema: target.schema?.value || null });
  };

  const diff = state.phase === "done" ? state.summary : null;
  const picked = new Set(pickedOf(state));
  const noSql = diff && !diff.sqlAvailable ? noSqlText(t, diff.reason) : null;

  let body: ReactNode;
  if (diff?.entries.length && source && target) {
    body = (
      <SchemaDiffEntries
        diff={diff}
        picked={picked}
        names={{ source: source.name, target: target.name }}
        locked={busy ?? noSql ?? undefined}
        mobile={mobile}
        onPick={(indexes, on) => actions.pick(tab.id, indexes, on)}
      />
    );
  } else {
    body = <EmptyNote>{t(diff ? "database.schemaDiff.identical" : running ? "database.diff.comparing" : "database.schemaDiff.notYet")}</EmptyNote>;
  }

  const progress = state.progress;
  const reading = progress && (progress.side === "source" ? source : target);
  const scriptBlocked = !diff?.entries.length ? t("database.diff.blocked.nothing") : noSql ?? (picked.size ? null : t("database.diff.blocked.nothingPicked"));
  const drops = diff ? droppedData(diff, [...picked]) : { tables: 0, columns: 0 };
  const dropsMessage = [
    drops.tables > 0 && t("database.schemaDiff.dropsTables", { count: drops.tables, n: formatNumber(drops.tables) }),
    drops.columns > 0 && t("database.schemaDiff.dropsColumns", { count: drops.columns, n: formatNumber(drops.columns) }),
  ].filter(Boolean).join(" ");
  const ask = dropsMessage ? t("database.schemaDiff.dropsTitle") : undefined;
  const scriptTab = target ? t("database.diff.scriptTab", { target: target.name }) : "";
  const confirmOpen = useProductionConfirm(undefined, () => {
    if (target) void actions.openSql(sessionId, tab.id, target.endpoint, scriptTab);
  }, dropsMessage, { confirmLabel: t("database.diff.openSql", { target: target?.name ?? "" }), ask });
  const confirmSave = useProductionConfirm(undefined, () => {
    if (target) void actions.saveSql(tab.id, dumpFileName(`${target.database}-schema-diff`, new Date()));
  }, dropsMessage, { confirmLabel: t("database.diff.saveSql"), ask });
  const footer = (
    <DiffFooter
      state={state}
      mobile={mobile}
      blocked={blocked}
      onCompare={compare}
      progress={(
        <ToolProgress
          percent={progress ? Math.round(((progress.side === "target" ? 1 : 0) + (progress.objects ? (progress.objectsDone ?? 0) / progress.objects : 0)) * 50) : 0}
          detail={progress?.current ?? undefined}
          label={view.waiting(progress) ?? (reading && progress?.objects !== undefined
            ? t("database.schemaDiff.reading", { name: reading.name, done: formatNumber(progress.objectsDone ?? 0), total: formatNumber(progress.objects) })
            : t("database.diff.comparing"))}
          onCancel={() => void actions.cancel(tab.id)}
        />
      )}
      done={diff && target ? {
        text: [
          t("database.schemaDiff.found", { count: diff.entries.length, n: formatNumber(diff.entries.length) }),
          diff.sqlAvailable && diff.entries.length > 0 && t("database.schemaDiff.picked", {
            count: picked.size, n: formatNumber(picked.size), total: formatNumber(diff.entries.filter(scriptable).length),
          }),
        ].filter(Boolean).join(" · "),
        target: target.name,
        open: { blocked: scriptBlocked, onRun: confirmOpen.request },
        save: { blocked: scriptBlocked, onRun: confirmSave.request },
      } : null}
    />
  );

  return (
    <ToolLayout
      data-db-schema-diff
      label={t("database.tools.schemaDiff.title")}
      mobile={mobile}
      side={(
        <DiffSidesSection view={view} tabId={tab.id} actions={actions} />
      )}
      main={{ title: t("database.schemaDiff.results"), body }}
      footer={footer}
      dialog={<>{confirmOpen.dialog}{confirmSave.dialog}</>}
    />
  );
}
