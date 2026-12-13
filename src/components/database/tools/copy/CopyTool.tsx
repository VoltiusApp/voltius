import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { DbCopyMode } from "@/services/database";
import { firstReason } from "@/lib/database/tools";
import { tableLabel } from "@/lib/database/sql";
import { planEffects, writeWarning } from "@/lib/database/writeEffects";
import { tableTarget } from "@/stores/databaseStore";
import { copyKey, useCopyState, useDatabaseCopyStore, type CopyRun } from "@/stores/databaseCopyStore";
import { FormSelect } from "@/components/shared/FormSelect";
import { formInputClass, formInputStyle } from "@/components/shared/Panel";
import { confirmMessage, useProductionConfirm } from "../../shared/useProductionConfirm";
import { ToolChoice, ToolLayout, ToolSection } from "../shared/ToolFrame";
import type { ToolViewProps } from "../ToolTabView";
import { DiffSidesSection } from "../diff/DiffSides";
import { useDiffSides, useScope, type SideTexts } from "../diff/useDiffSides";
import { CopyFooter, CopyProgressBar } from "./CopyFooter";
import { CopyPlan } from "./CopyPlan";
import { copyText } from "./copyText";
import { reasonTitle } from "@/components/shared/greyed";

const PLAN_DELAY_MS = 300;

const MODES: readonly DbCopyMode[] = ["create", "append", "replace"];

const COPY_TEXTS: SideTexts = {
  title: "database.copy.sides",
  sourceHint: "database.copy.sourceHint",
  targetHint: "database.copy.targetHint",
  pick: "database.copy.copyTo",
  direction: "database.copy.direction",
  noOthers: "database.copy.noOthers",
  blocked: "database.copy.blocked",
};

export function CopyTool(props: ToolViewProps) {
  const { sessionId, tab, layout } = props;
  const { t } = useTranslation();
  const state = useCopyState(tab.id);
  const actions = useDatabaseCopyStore.getState();
  const view = useDiffSides(props, state, { withSelf: true, texts: COPY_TEXTS });
  const { source, target, ends, busy } = view;
  const mobile = layout === "mobile";
  const sourceScope = useScope(source);
  const targetScope = useScope(target);

  const preset = tab.tool?.table ?? null;
  const sourceTable = (preset && sourceScope?.schema === preset.schema && sourceScope.tables.find((x) => x.name === preset.table)) || null;
  const name = state.targetName ?? sourceTable?.name ?? "";
  const targetName = name.trim();
  const run: CopyRun | null = ends && source && target && sourceScope && targetScope && sourceTable && targetName
    ? {
      ...ends,
      request: {
        source: tableTarget(source.engine, { schema: sourceScope.schema, table: sourceTable.name }),
        target: tableTarget(target.engine, { schema: targetScope.schema, table: targetName }),
        mode: state.mode,
      },
    }
    : null;
  const key = run && copyKey(run);

  const sideBlocked = view.blocked({ loading: !!ends && (!sourceScope || !targetScope) });
  const asked = state.preview?.key ?? null;
  const plannable = !!key && !sideBlocked;
  useEffect(() => {
    if (!plannable || !key || asked === key) return undefined;
    const timer = setTimeout(() => void useDatabaseCopyStore.getState().preview(tab.id, JSON.parse(key) as CopyRun), PLAN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [plannable, key, asked, tab.id]);

  const preview = key && state.preview?.key === key ? state.preview : null;
  const plan = preview?.plan ?? null;
  const targetConnection = target?.connection;
  const copyBlocked = firstReason("database.copy.blocked", {
    noTable: !sourceTable,
    targetHost: !!target && !targetConnection,
    readOnly: !!targetConnection?.database?.read_only,
    noName: !targetName,
    planning: !preview || (!preview.plan && !preview.error),
    planFailed: !!preview?.error,
  });
  const blocked = sideBlocked ?? (copyBlocked && t(copyBlocked, { name: target?.name })) ?? (plan?.refused ? copyText(t, "refused", plan.refused) : null);

  const targetLabel = target && targetScope ? tableLabel(target.engine, { schema: targetScope.schema, table: targetName }) : targetName;
  const sourceLabel = source && sourceTable && sourceScope ? tableLabel(source.engine, { schema: sourceScope.schema, table: sourceTable.name }) : "";
  const mode = plan?.mode ?? state.mode;
  const replace = plan?.mode === "replace";
  const runLabel = t(`database.copy.run.${mode ?? "create"}`, { table: targetLabel });
  const effects = planEffects(plan);
  const start = () => {
    if (run && plan) void actions.copy(sessionId, tab.id, tab.database, { ...run, request: { ...run.request, mode: plan.mode } }, effects);
  };
  const warning = writeWarning(t, effects, replace ? { message: t("database.copy.replaceMessage", { table: targetLabel }), table: targetLabel } : null);
  const message = targetConnection
    ? confirmMessage(t, targetConnection, "database.copy.productionMessage", { table: targetLabel }, warning)
    : warning;
  const confirm = useProductionConfirm(targetConnection, start, message, {
    confirmLabel: runLabel,
    productionTitle: t("database.copy.productionTitle"),
    ask: replace ? t("database.copy.replaceTitle", { table: targetLabel }) : undefined,
  });

  const modeBlocked = (choice: DbCopyMode) => {
    if (busy) return busy;
    if (!plan) return t("database.copy.blocked.noPlan");
    const missing = choice === "create" ? plan.targetExists : !plan.targetExists;
    if (!missing) return undefined;
    return copyText(t, "refused", choice === "create" ? { kind: "tableExists" } : { kind: "tableMissing" });
  };

  const tables = sourceScope?.tables ?? [];
  const tableField = t("database.copy.table");
  const sourceExtra = (
    <FormSelect
      className="w-full"
      title={tableField}
      ariaLabel={tableField}
      disabled={!!busy || tables.length === 0}
      tooltip={busy ?? (tables.length === 0 ? t(source?.loading ? "database.copy.tablesLoading" : "database.copy.noTables") : undefined)}
      value={sourceTable?.name ?? ""}
      options={[
        { value: "", label: t("database.copy.chooseTable"), disabled: true },
        ...tables.map((x) => ({ value: x.name, label: x.name })),
      ]}
      onChange={(table) => { if (sourceScope) actions.pickTable(sessionId, tab.id, { schema: sourceScope.schema, table }); }}
    />
  );
  const targetExtra = target && (
    <input
      data-copy-target-name
      aria-label={t("database.copy.targetName")}
      placeholder={t("database.copy.targetName")}
      value={name}
      disabled={!!busy}
      {...reasonTitle(busy)}
      className={formInputClass}
      style={formInputStyle}
      onChange={(e) => actions.setTargetName(tab.id, e.target.value)}
    />
  );

  const modes = (
    <ToolSection title={t("database.copy.modeTitle")}>
      <div role="radiogroup" aria-label={t("database.copy.modeTitle")} className="flex flex-col py-1">
        {MODES.map((choice) => {
          const reason = modeBlocked(choice);
          return (
            <ToolChoice
              key={choice}
              data-copy-mode={choice}
              checked={mode === choice}
              label={t(`database.copy.mode.${choice}`)}
              detail={plan && reason && reason !== busy ? reason : t(`database.copy.modeHint.${choice}`)}
              blocked={reason}
              danger={choice === "replace"}
              onPick={() => actions.setMode(tab.id, choice)}
            />
          );
        })}
      </div>
    </ToolSection>
  );

  const waiting = view.waiting(preview?.waiting ?? null);
  const empty = !run ? t("database.copy.notYet") : waiting ?? t("database.copy.planning");
  const footer = (
    <CopyFooter
      state={state}
      mobile={mobile}
      blocked={blocked}
      runLabel={runLabel}
      table={targetLabel}
      onRun={confirm.request}
      onOpen={() => void actions.openTarget(sessionId, tab.id)}
      progress={(
        <CopyProgressBar
          progress={state.progress}
          waiting={view.waiting(state.progress)}
          names={{ source: sourceLabel, target: targetLabel }}
          onCancel={() => void actions.cancel(tab.id)}
        />
      )}
    />
  );

  return (
    <ToolLayout
      data-db-copy
      label={t("database.tools.copyTable.title")}
      mobile={mobile}
      side={(
        <>
          <DiffSidesSection
            view={view}
            tabId={tab.id}
            actions={actions}
            swap={false}
            extra={{ source: sourceExtra, target: targetExtra }}
          />
          {modes}
        </>
      )}
      main={{ title: t("database.copy.plan"), body: <CopyPlan preview={preview} empty={empty} mobile={mobile} onPlanAgain={() => actions.planAgain(tab.id)} /> }}
      footer={footer}
      dialog={confirm.dialog}
    />
  );
}
