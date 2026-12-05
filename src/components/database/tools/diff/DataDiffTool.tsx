import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { dataScriptBlocker, foldsNames, scopeTables, tablePairs, type TablePair } from "@/lib/database/diffModel";
import { dumpFileName } from "@/lib/database/dumpModel";
import { tableTarget } from "@/stores/databaseStore";
import { useDataDiffState, useDatabaseDataDiffStore } from "@/stores/databaseDataDiffStore";
import { formatSize } from "@/components/filetransfer/SFTPTypes";
import { formatNumber } from "@/utils/localeFormat";
import { EmptyNote } from "../../shared/ResultStates";
import { ToolLayout, ToolOption, ToolSection } from "../shared/ToolFrame";
import { ToolProgress, elapsedSeconds } from "../shared/ToolOutcome";
import type { ToolViewProps } from "../ToolTabView";
import { DataDiffCounts, DataDiffSample, countsOf } from "./DataDiffSample";
import { DataDiffTables } from "./DataDiffTables";
import { DiffFooter } from "./DiffFooter";
import { DiffSidesSection } from "./DiffSides";
import { noSqlText } from "./diffText";
import { useDiffSides, type DiffEnd } from "./useDiffSides";

function useScope(end: DiffEnd | null) {
  const tree = end?.tree ?? null;
  const engine = end?.engine;
  const schema = end?.schema?.value ?? null;
  return useMemo(() => (engine ? scopeTables(tree, engine, schema) : null), [tree, engine, schema]);
}

export function DataDiffTool(props: ToolViewProps) {
  const { sessionId, tab, layout } = props;
  const { t } = useTranslation();
  const state = useDataDiffState(tab.id);
  const actions = useDatabaseDataDiffStore.getState();
  const view = useDiffSides(props, state);
  const { source, target, ends, busy } = view;
  const mobile = layout === "mobile";
  const running = state.phase === "running";

  const tabIsSource = !state.swapped;
  const sourceScope = useScope(source);
  const targetScope = useScope(target);
  const fold = !!source && !!target && foldsNames(source.engine, target.engine);
  const pairs = useMemo(
    () => (sourceScope && targetScope ? tablePairs(sourceScope.tables, targetScope.tables, fold) : null),
    [sourceScope, targetScope, fold],
  );
  const tabScope = tabIsSource ? sourceScope : targetScope;
  const tabSide = (pair: TablePair) => (tabIsSource ? pair.source : pair.target);
  const preset = tab.tool?.table ?? null;
  const chosen = (preset && tabScope?.schema === preset.schema && pairs?.find((pair) => tabSide(pair)?.name === preset.table)) || null;
  const usable = chosen && !chosen.reason && chosen.source && chosen.target ? chosen : null;

  const blocked = view.blocked({ loading: !pairs, noTable: !usable });
  const names = { source: source?.name ?? "", target: target?.name ?? "" };

  const compare = () => {
    if (!ends || !source || !target || !usable?.source || !usable.target || !sourceScope || !targetScope) return;
    void actions.compare(sessionId, tab.id, tab.database, {
      ...ends,
      request: {
        source: tableTarget(source.engine, { schema: sourceScope.schema, table: usable.source.name }),
        target: tableTarget(target.engine, { schema: targetScope.schema, table: usable.target.name }),
        columns: null,
        skipDeletes: state.skipDeletes,
      },
    });
  };
  const pick = (pair: TablePair) => {
    const own = tabSide(pair);
    if (own && tabScope) actions.pickTable(sessionId, tab.id, { schema: tabScope.schema, table: own.name });
  };

  const summary = state.phase === "done" ? state.summary : null;
  const table = usable?.name ?? "";
  const scriptBlocked = (opening: boolean) => {
    if (!summary) return null;
    if (!summary.sqlAvailable) return noSqlText(t, summary.reason);
    const key = dataScriptBlocker(summary, opening);
    return key && t(key, { size: formatSize(summary.scriptBytes ?? 0) });
  };

  let body: ReactNode;
  if (summary) body = <DataDiffSample summary={summary} names={names} mobile={mobile} />;
  else body = <EmptyNote>{t(running ? "database.diff.comparing" : "database.dataDiff.notYet")}</EmptyNote>;

  const progress = state.progress;
  const footer = (
    <DiffFooter
      state={state}
      mobile={mobile}
      blocked={blocked}
      onCompare={compare}
      progress={(
        <ToolProgress
          percent={null}
          detail={table}
          label={view.waiting(progress) ?? (progress?.compared !== undefined
            ? t("database.dataDiff.compared", { count: progress.compared, n: formatNumber(progress.compared) })
            : t("database.diff.comparing"))}
          onCancel={() => void actions.cancel(tab.id)}
        />
      )}
      done={summary && target ? {
        text: (
          <>
            {t("database.dataDiff.done", { count: summary.compared, n: formatNumber(summary.compared), seconds: elapsedSeconds(summary.elapsedMs) })}
            {" · "}
            <DataDiffCounts counts={countsOf(summary)} />
          </>
        ),
        target: target.name,
        open: {
          blocked: scriptBlocked(true),
          onRun: () => void actions.openSql(sessionId, tab.id, target.endpoint, t("database.diff.scriptTab", { target: target.name })),
        },
        save: {
          blocked: scriptBlocked(false),
          onRun: () => void actions.saveSql(tab.id, dumpFileName(`${target.database}-${table}-data-diff`, new Date())),
        },
      } : null}
    />
  );

  const loadingKey = !ends ? "database.diff.blocked.noOther" : source?.loading || target?.loading ? "database.dataDiff.tablesLoading" : "database.dataDiff.noTables";
  return (
    <ToolLayout
      data-db-data-diff
      label={t("database.tools.dataDiff.title")}
      mobile={mobile}
      side={(
        <>
          <DiffSidesSection view={view} tabId={tab.id} actions={actions} />
          <ToolSection title={t("database.dataDiff.table")}>
            <DataDiffTables pairs={pairs} chosen={chosen} empty={t(loadingKey)} busy={busy} names={names} onPick={pick} />
            <ToolOption
              data-data-diff-option="skip-deletes"
              className="border-t border-t-(--t-border)"
              checked={state.skipDeletes}
              label={t("database.dataDiff.skipDeletes")}
              hint={t("database.dataDiff.skipDeletesHint")}
              reason={busy}
              onChange={(on) => actions.setSkipDeletes(tab.id, on)}
            />
          </ToolSection>
        </>
      )}
      main={{ title: t("database.dataDiff.results"), body }}
      footer={footer}
    />
  );
}
