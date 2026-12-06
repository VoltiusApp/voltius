import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { Connection } from "@/types";
import type { DbDesignPlan, DbDiffNote } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { sqlScript, tableLabel } from "@/lib/database/sql";
import { useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { changeStatements, useDatabaseDesignStore, type DesignState } from "@/stores/databaseDesignStore";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { writeClipboard } from "@/utils/clipboard";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { CopyButton } from "../shared/CopyButton";
import { SqlPreview } from "../shared/SqlEditor";
import { EditButton } from "../shared/useResultEditing";
import { confirmMessage, useProductionConfirm } from "../shared/useProductionConfirm";
import { changeText, noteText } from "../tools/diff/diffText";
import { WarnLine } from "../tools/shared/ToolFrame";
import { ToolProgress } from "../tools/shared/ToolOutcome";

const DANGER = new Set<DbDiffNote["kind"]>(["dropsColumnData", "sqliteRebuildLoses"]);

const designNote = (t: TFunction, note: DbDiffNote) =>
  note.kind === "dropsColumnData" ? t("database.design.note.dropsColumnData", { column: note.column }) : noteText(t, note);

function ReviewError({ text, ...data }: { text: string; "data-design-blocked"?: boolean }) {
  return <ErrorBanner {...data} role="alert" className="" error={text} />;
}

function SqlBlock({ engine, label, text }: { engine: DbSessionState["engine"]; label?: string; text: string }) {
  return (
    <div className="flex flex-col gap-1.5 shrink-0">
      {label && <h3 className="text-xs font-semibold text-(--t-text-secondary)">{label}</h3>}
      <div data-design-sql className="flex flex-col rounded-lg overflow-hidden bg-(--t-bg-base)" style={{ boxShadow: "var(--t-ring)" }}>
        <SqlPreview engine={engine} text={text} maxHeight="14rem" />
      </div>
    </div>
  );
}

function PlanBody({ plan, engine, table }: { plan: DbDesignPlan; engine: DbSessionState["engine"]; table: string }) {
  const { t } = useTranslation();
  const lines = [
    ...plan.renames.map((r) => t(`database.design.rename.${r.what}`, { from: r.from, to: r.to })),
    ...plan.changes.map((c) => changeText(t, c)),
    ...(plan.alsoChanges.length ? [t("database.design.review.alsoChanges", { tables: plan.alsoChanges.map((x) => tableLabel(engine, x)).join(", ") })] : []),
  ];
  return (
    <>
      {lines.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-xs font-semibold text-(--t-text-secondary)">{t("database.design.review.changes")}</h3>
          <ul data-design-changes className="flex flex-col gap-1 text-sm text-(--t-text-primary)">
            {lines.map((line, i) => (
              <li key={i} className="flex items-start gap-2">
                <span aria-hidden className="w-1.5 h-1.5 mt-1.5 shrink-0 rounded-full bg-(--t-text-dim)" />
                <span className="min-w-0 wrap-break-word">{line}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.rebuild && <WarnLine danger data-design-note="rebuild">{t("database.design.review.rebuild", { table })}</WarnLine>}
      {plan.notes.map((note, i) => (
        <WarnLine key={i} danger={DANGER.has(note.kind)} data-design-note={note.kind}>{designNote(t, note)}</WarnLine>
      ))}
      {plan.blocked && <ReviewError data-design-blocked text={designNote(t, plan.blocked)} />}
      {plan.transactional && !plan.rebuild && !plan.blocked && plan.statements.length > 0 && (
        <p data-design-transactional className="text-xs text-(--t-text-dim)">{t("database.design.review.transactional")}</p>
      )}
      {plan.statements.length ? <SqlBlock engine={engine} text={sqlScript(plan.statements)} /> : <p className="text-sm text-(--t-text-dim)">{t("database.design.review.nothing")}</p>}
    </>
  );
}

export function DesignReview({ sessionId, tabId, database, session, connection, design }: {
  sessionId: string; tabId: string; database: string | null; session: DbSessionState; connection: Connection; design: DesignState;
}) {
  const { t } = useTranslation();
  const { closeReview, apply, cancel } = useDatabaseDesignStore.getState();
  const addTab = useDatabaseStore((s) => s.addTab);
  const { copied, flash } = useCopiedFlash(1500);
  const { plan, planning, planError, applying, applyError, outcome, ran, draft } = design;
  const { engine } = session;
  const table = tableLabel(engine, { schema: draft.schema, table: draft.name });
  const drops = plan?.changes.flatMap((c) => (c.kind === "columnRemoved" ? [c.column] : [])) ?? [];
  const risk = [
    drops.length > 0 && t("database.design.review.dropsMessage", { columns: drops.join(", ") }),
    plan?.rebuild && t("database.design.review.rebuildMessage", { table }),
  ].filter(Boolean).join(" ") || null;
  const confirm = useProductionConfirm(
    connection.database?.environment,
    () => void apply(sessionId, tabId),
    confirmMessage(t, connection, "database.design.review.productionMessage", { table }, risk ?? false),
    {
      confirmLabel: t("database.workspace.edit.apply"),
      ask: risk ? t(drops.length ? "database.design.review.dropsTitle" : "database.design.review.rebuildTitle", { table }) : undefined,
    },
  );
  const failed = outcome?.error ? { ...outcome, error: outcome.error } : null;
  if (!planning && !plan && !planError && !failed) return null;

  const close = () => closeReview(tabId);
  const openQuery = (name: string, statements: string[]) => {
    addTab(sessionId, { name, text: sqlScript(statements), database });
    close();
  };
  const applyBlock = !plan
    ? t("database.workspace.edit.reviewLoading")
    : plan.blocked ? designNote(t, plan.blocked) : plan.statements.length ? null : t("database.design.review.nothing");

  let body: ReactNode;
  let footer: ReactNode;
  if (failed) {
    const done = ran.length;
    const total = done + changeStatements(failed.remaining).length;
    body = (
      <>
        <p data-design-outcome className="text-sm text-(--t-text-primary)">
          {t(done ? "database.design.outcome.partial" : "database.design.outcome.nothingRan", { done, total })}
        </p>
        <ReviewError text={failed.error} />
        {ran.length > 0 && <SqlBlock engine={engine} label={t("database.design.outcome.ran")} text={sqlScript(ran)} />}
        <SqlBlock engine={engine} label={t("database.design.outcome.notRun")} text={sqlScript(failed.remaining)} />
      </>
    );
    footer = (
      <>
        <EditButton
          data-design-open-remaining
          icon="lucide:square-pen"
          label={t("database.design.outcome.openRemaining")}
          block={failed.remaining.length ? null : t("database.design.review.nothing")}
          onClick={() => openQuery(t("database.design.outcome.remainingTab", { table }), failed.remaining)}
        />
        <EditButton icon="lucide:x" label={t("common.action.close")} onClick={close} />
      </>
    );
  } else {
    body = (
      <>
        {planning && (
          <p role="status" className="flex items-center gap-2 text-sm text-(--t-text-dim)">
            <Icon icon="lucide:loader-circle" width={16} className="animate-spin" />
            {t("database.workspace.edit.reviewLoading")}
          </p>
        )}
        {planError && <ReviewError text={describeError(planError, t)} />}
        {plan && <PlanBody plan={plan} engine={engine} table={table} />}
        {applyError && <ReviewError text={describeError(applyError, t)} />}
      </>
    );
    footer = applying ? (
      <div className="flex-1">
        <ToolProgress percent={null} label={t("database.workspace.edit.applying")} onCancel={() => void cancel(tabId)} />
      </div>
    ) : (
      <>
        <CopyButton copied={copied} disabled={!plan?.statements.length} onClick={() => { if (plan) void writeClipboard(sqlScript(plan.script)).then(() => flash()); }} />
        <EditButton
          data-design-open
          icon="lucide:square-pen"
          label={t("database.table.openAsQuery")}
          block={plan?.statements.length ? null : applyBlock}
          onClick={() => { if (plan) openQuery(t("database.design.review.scriptTab", { table }), plan.script); }}
        />
        <span className="flex-1" />
        <EditButton icon="lucide:x" label={t("common.action.cancel")} onClick={close} />
        <EditButton data-design-apply variant="accent" icon="lucide:check" label={t("database.workspace.edit.apply")} block={applyBlock} onClick={confirm.request} />
      </>
    );
  }

  return (
    <>
      <Modal onClose={close}>
        <ModalCard solid className="flex flex-col w-[min(48rem,calc(100vw-2rem))] max-h-[85vh]">
          <div data-design-review-dialog className="flex flex-col min-h-0">
            <div className="flex items-center gap-3 px-5 pt-5 pb-3">
              <Icon icon="lucide:file-code" width={18} className="text-(--t-accent)" />
              <h2 className="text-sm font-semibold text-(--t-text-bright) truncate">{t("database.design.review.title", { table })}</h2>
            </div>
            <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-y-auto px-5">{body}</div>
            <div className="flex items-center gap-2 px-5 py-4">{footer}</div>
          </div>
        </ModalCard>
      </Modal>
      {confirm.dialog}
    </>
  );
}
