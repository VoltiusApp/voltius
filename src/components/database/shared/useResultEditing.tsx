import { useEffect, useMemo, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import { activeSchema, activeTab, editLock, isBusy, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { describeError } from "@/services/backendErrors";
import {
  blockedKey, changeCount, editPlan, gridRows, isPlan, lastAddedKey, type CellEdits, type EditAction, type EditPlan, type GridRow, type RowKey,
} from "@/lib/database/editing";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { formatNumber } from "@/utils/localeFormat";
import { SqlPreview } from "./SqlEditor";
import type { CellEditing } from "./ResultCell";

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
  const [confirming, setConfirming] = useState(false);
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
  const commit = () => {
    setConfirming(false);
    if (plan) void applyChanges(sessionId, plan);
  };
  const environment = settings?.environment;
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
    apply: () => (environment === "production" ? setConfirming(true) : commit()),
    confirm: confirming && environment && (
      <ConfirmModal
        tone="warning"
        icon="lucide:shield-alert"
        title={t("database.workspace.edit.productionTitle")}
        message={t("database.workspace.edit.productionMessage", {
          count,
          n: formatNumber(count),
          name: connectionDisplayName(connection),
          environment: t(`database.form.environment.${environment}`),
        })}
        confirmLabel={t("database.workspace.edit.apply")}
        onConfirm={commit}
        onCancel={() => setConfirming(false)}
      />
    ),
  };
}

export function DiscardStagedPrompt({ sessionId, session }: { sessionId: string; session: DbSessionState }) {
  const { t } = useTranslation();
  const confirmDiscard = useDatabaseStore((s) => s.confirmDiscard);
  const cancelDiscard = useDatabaseStore((s) => s.cancelDiscard);
  const count = activeTab(session).discardPrompt;
  if (count === null) return null;
  return (
    <ConfirmModal
      tone="warning"
      icon="lucide:undo-2"
      title={t("database.workspace.edit.discardTitle", { count, n: formatNumber(count) })}
      message={t("database.workspace.edit.discardMessage")}
      confirmLabel={t("database.workspace.edit.discard")}
      busy={isBusy(session)}
      onConfirm={() => void confirmDiscard(sessionId)}
      onCancel={() => cancelDiscard(sessionId)}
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
      (statements) => live && setShown({ text: statements.map((s) => `${s};`).join("\n\n") }),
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

type EditButtonProps = Omit<ComponentProps<typeof ToolbarButton>, "onClick"> & {
  block?: string | null;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
};

/** A results toolbar button, greyed out with `block` as its reason. */
export function EditButton({ block = null, onClick, title, ...rest }: EditButtonProps) {
  return (
    <ToolbarButton
      iconSize={14}
      className="h-7! px-2.5! text-xs!"
      aria-disabled={!!block || undefined}
      title={block ?? title}
      onClick={(e) => { if (!block) onClick(e); }}
      {...rest}
    />
  );
}

export function deleteToggle(restore: boolean, many: boolean) {
  return restore
    ? { icon: "lucide:archive-restore", label: many ? "database.workspace.edit.restoreRows" : "database.workspace.edit.restoreRow" }
    : { icon: "lucide:trash-2", label: many ? "database.workspace.edit.deleteRows" : "database.workspace.edit.deleteRow" };
}
