import { useEffect, useMemo, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import { activeSchema, activeTab, editLock, isBusy, useDatabaseStore, type DbSessionState, type RiskPrompt } from "@/stores/databaseStore";
import { describeError } from "@/services/backendErrors";
import {
  blockedKey, changeCount, editPlan, gridRows, isPlan, lastAddedKey, type CellEdits, type EditAction, type EditPlan, type GridRow, type RowKey,
} from "@/lib/database/editing";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { formatNumber } from "@/utils/localeFormat";
import { sqlScript } from "@/lib/database/sql";
import { SqlPreview } from "./SqlEditor";
import { hostLabels, useProductionConfirm } from "./useProductionConfirm";
import type { CellEditing } from "./ResultCell";
import { reasonTitle } from "@/components/shared/greyed";

export interface ResultEditing {
  plan: EditPlan | null;
  /** Why the result can't be edited, or null when it can. */
  blocked: string | null;
  /** Why staged changes can't change or be applied now (this tab's apply or run, or the connection busy), or null. */
  locked: string | null;
  cells: CellEditing;
  rows: GridRow[];
  count: number;
  /** "3 changes" */
  countLabel: string;
  reviewTitle: string;
  canUndo: boolean;
  dispatch: (action: EditAction) => void;
  setCells: (row: GridRow, cells: CellEdits) => void;
  /** Stages a new row and returns its key. */
  addRow: () => RowKey | null;
  apply: () => void;
  confirm: ReactNode;
}

export function useResultEditing(sessionId: string, session: DbSessionState, connection: Connection, indices: number[]): ResultEditing {
  const { t } = useTranslation();
  const stage = useDatabaseStore((s) => s.stage);
  const applyChanges = useDatabaseStore((s) => s.applyChanges);
  const { engine } = session;
  const schema = activeSchema(session).tree;
  const tab = activeTab(session);
  const { editSource, result, edits } = tab;
  const settings = connection.database;
  const readOnly = !!settings?.read_only;
  const columns = result?.columns ?? null;
  const planned = useMemo(() => editPlan(engine, schema, editSource, columns, readOnly), [engine, schema, editSource, columns, readOnly]);
  const rows = useMemo(
    () => gridRows(result?.rows ?? [], indices, edits.current, columns?.length ?? 0),
    [result?.rows, indices, edits, columns],
  );
  const plan = isPlan(planned) ? planned : null;
  const lock = editLock(tab);
  const reason = blockedKey(lock, planned);
  const held = lock ?? (isBusy(session) ? "database.export.busy" : null);
  const locked = held && t(held);
  const blocked = reason && t(reason);
  const cells = useMemo<CellEditing>(() => ({
    columnEditable: plan?.columns.map((c) => c !== null) ?? [],
    nullable: plan?.columns.map((c) => !!c?.nullable) ?? [],
    blocked,
  }), [plan, blocked]);
  const count = changeCount(edits.current);
  const dispatch = (action: EditAction) => stage(sessionId, action);
  const production = useProductionConfirm(
    connection,
    () => { if (plan) void applyChanges(sessionId, plan); },
    t("database.workspace.edit.productionMessage", { count, n: formatNumber(count), ...hostLabels(t, connection) }),
  );
  return {
    plan,
    blocked,
    locked,
    cells,
    rows,
    count,
    countLabel: t("database.workspace.edit.changes", { count, n: formatNumber(count) }),
    reviewTitle: t("database.workspace.edit.reviewTitle", { count, n: formatNumber(count) }),
    canUndo: edits.past.length > 0,
    dispatch,
    setCells: (row, values) => dispatch({ type: "set", row: row.key, cells: values, original: row.original }),
    addRow: () => {
      dispatch({ type: "add" });
      const after = useDatabaseStore.getState().sessions[sessionId];
      return after ? lastAddedKey(activeTab(after).edits.current) : null;
    },
    apply: production.request,
    confirm: production.dialog,
  };
}

const RISK_PREVIEW_CHARS = 400;

function RiskDetails({ prompt }: { prompt: RiskPrompt }) {
  const { t } = useTranslation();
  const preview = prompt.statements.map((sql) => (sql.length > RISK_PREVIEW_CHARS ? `${sql.slice(0, RISK_PREVIEW_CHARS)} …` : sql));
  return (
    <>
      <ul className="flex flex-col gap-1 text-xs text-(--t-status-error)">
        {prompt.risks.map((risk) => (
          <li key={risk} className="flex items-center gap-2">
            <span aria-hidden className="w-1.5 h-1.5 shrink-0 rounded-full bg-(--t-status-error)" />
            {t(`database.risk.reason.${risk}`)}
          </li>
        ))}
      </ul>
      <pre
        data-db-risky-sql
        className="max-h-40 overflow-auto m-0 p-2 rounded-md font-mono text-[11px] leading-4 whitespace-pre-wrap wrap-break-word text-(--t-text-secondary) bg-(--t-bg-input)"
        style={{ boxShadow: "var(--t-ring)" }}
      >
        {preview.join(";\n\n")}
      </pre>
    </>
  );
}

/** What the active tab's held run waits on: staged changes to discard, or statements to confirm. */
export function HeldRunPrompt({ sessionId, session, connection }: { sessionId: string; session: DbSessionState; connection: Connection }) {
  const { t } = useTranslation();
  const confirmHeld = useDatabaseStore((s) => s.confirmHeld);
  const cancelHeld = useDatabaseStore((s) => s.cancelHeld);
  const { id, discardPrompt: count, riskPrompt } = activeTab(session);
  if (count === null && !riskPrompt) return null;
  const staged = count ?? 0;
  const prompt = riskPrompt
    ? {
      tone: "danger" as const,
      icon: "lucide:shield-alert",
      title: t("database.risk.title"),
      message: t("database.risk.message", hostLabels(t, connection)),
      confirmLabel: t("database.risk.confirm"),
      children: <RiskDetails prompt={riskPrompt} />,
    }
    : {
      tone: "warning" as const,
      icon: "lucide:undo-2",
      title: t("database.workspace.edit.discardTitle", { count: staged, n: formatNumber(staged) }),
      message: t("database.workspace.edit.discardMessage"),
      confirmLabel: t("database.workspace.edit.discard"),
    };
  return (
    <ConfirmModal
      {...prompt}
      busy={isBusy(session)}
      onConfirm={() => void confirmHeld(sessionId, id)}
      onCancel={() => cancelHeld(sessionId, id)}
    />
  );
}

/** The statements Apply would run, built by the backend from the staged changes. */
export function ChangesPreview({ sessionId, session, plan, fontSize, bannerClassName }: {
  sessionId: string; session: DbSessionState; plan: EditPlan; fontSize?: string; bannerClassName: string;
}) {
  const { t } = useTranslation();
  const previewChanges = useDatabaseStore((s) => s.previewChanges);
  const [shown, setShown] = useState<{ text: string } | { error: string } | null>(null);
  const edits = activeTab(session).edits.current;

  useEffect(() => {
    let live = true;
    setShown(null);
    previewChanges(sessionId, plan).then(
      (statements) => live && setShown({ text: sqlScript(statements) }),
      (e) => live && setShown({ error: describeError(e, t) }),
    );
    return () => { live = false; };
  }, [previewChanges, sessionId, plan, edits, t]);

  if (!shown) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-(--t-text-dim)" role="status">
        <Icon icon="lucide:loader-circle" width={16} className="animate-spin" />
        {t("database.workspace.edit.reviewLoading")}
      </div>
    );
  }
  if ("error" in shown) return <ErrorBanner className={bannerClassName} error={shown.error} onDismiss={() => setShown({ text: "" })} />;
  return <SqlPreview engine={session.engine} text={shown.text} fontSize={fontSize} />;
}

const HINT_MS = 3000;

/** A message that clears itself, for an action tapped or tried while greyed out. */
export function useTransientHint(): [string | null, (hint: string) => void] {
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => {
    if (!hint) return;
    const id = setTimeout(() => setHint(null), HINT_MS);
    return () => clearTimeout(id);
  }, [hint]);
  return [hint, setHint];
}

export function HintPill({ hint, className = "bottom-3" }: { hint: string | null; className?: string }) {
  if (!hint) return null;
  return (
    <div
      role="status"
      className={`absolute z-20 left-1/2 -translate-x-1/2 max-w-[90%] px-3 py-1.5 rounded-lg text-xs text-center text-(--t-text-primary) bg-(--t-bg-elevated) ${className}`}
      style={{ boxShadow: "var(--t-ring)" }}
    >
      {hint}
    </div>
  );
}

type GuardedButtonProps = Omit<ComponentProps<typeof ToolbarButton>, "onClick"> & {
  block?: string | null;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
};

/** Greyed out with `block` as its tooltip, which a disabled button would not show. */
export function GuardedButton({ block = null, onClick, title, ...rest }: GuardedButtonProps) {
  return (
    <ToolbarButton
      aria-disabled={!!block || undefined}
      {...reasonTitle(block, title)}
      onClick={(e) => { if (!block) onClick(e); }}
      {...rest}
    />
  );
}

/** A results toolbar button. */
export function EditButton(props: GuardedButtonProps) {
  return <GuardedButton iconSize={14} className="h-7! px-2.5! text-xs!" {...props} />;
}

export function deleteToggle(restore: boolean, many: boolean) {
  return restore
    ? { icon: "lucide:archive-restore", label: many ? "database.workspace.edit.restoreRows" : "database.workspace.edit.restoreRow" }
    : { icon: "lucide:trash-2", label: many ? "database.workspace.edit.deleteRows" : "database.workspace.edit.deleteRow" };
}
