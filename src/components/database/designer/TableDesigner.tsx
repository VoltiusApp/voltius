import type { KeyboardEvent } from "react";
import type { Connection } from "@/types";
import { draftChanges, validateDraft } from "@/lib/database/designModel";
import { tableTriggers } from "@/lib/database/schemaObjects";
import { designUnavailable } from "@/lib/database/tools";
import { activeTransaction, isBusy, schemaOf, useDbConnected, type DbSessionState } from "@/stores/databaseStore";
import { useDatabaseDesignStore, useDesign } from "@/stores/databaseDesignStore";
import { formatNumber } from "@/utils/localeFormat";
import { primaryModifierLabel, primaryOnly } from "@/utils/primaryModifier";
import { DetailSections, detailsScroll, triggersSection } from "../shared/detailSections";
import { EditButton } from "../shared/useResultEditing";
import { DesignerColumns } from "./DesignerColumns";
import { DesignerIndexes } from "./DesignerIndexes";
import { DesignerKeys, type TargetTable } from "./DesignerKeys";
import { DesignReview } from "./DesignReview";
import { DraftInput, blankToNull, useDesignText, type DraftEdit } from "./designerParts";

export function TableDesigner({ sessionId, tabId, session, connection }: {
  sessionId: string; tabId: string; session: DbSessionState; connection: Connection;
}) {
  const { t, head } = useDesignText();
  const design = useDesign(tabId);
  const change = useDatabaseDesignStore((s) => s.change);
  const discard = useDatabaseDesignStore((s) => s.discard);
  const review = useDatabaseDesignStore((s) => s.review);
  const connected = useDbConnected(sessionId);
  const tab = session.tabs.find((x) => x.id === tabId);
  if (!design || !tab) return null;

  const { draft, details, applying } = design;
  const { engine } = session;
  const edit: DraftEdit = (fn) => change(tabId, fn);
  const tree = schemaOf(session, tab.database).tree;
  const tables: TargetTable[] = tree?.schemas.flatMap((s) => s.tables.filter((x) => x.kind === "table").map((x) => ({
    schema: s.name, table: x.name, columns: x.columns.map((c) => c.name),
  }))) ?? [];
  const triggers = draft.originalName === null ? [] : tableTriggers(tree?.schemas.find((s) => s.name === draft.schema), draft.originalName);
  const issueList = validateDraft(draft, details);
  const issueText = (code: string) => t(`database.design.issue.${code}`);
  const issues = new Map(issueList.flatMap((i) => (i.key ? [[i.key, issueText(i.code)] as const] : [])));
  const count = details ? draftChanges(draft, details) : null;
  const unavailable = designUnavailable({
    engine, readOnly: !!connection.database?.read_only, connected, mobile: false, view: false, transaction: activeTransaction(session) !== null,
  });
  const commentLock = engine === "sqlite" ? t("database.design.reason.commentSqlite") : false;
  const blocked = applying ? t("database.workspace.edit.applying")
    : unavailable ? t(unavailable)
    : issueList.length ? issueText(issueList[0].code)
    : count === 0 ? t("database.design.noChanges")
    : isBusy(session) ? t("database.design.reason.busy")
    : null;
  const openReview = () => { if (!blocked) void review(sessionId, tabId); };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!primaryOnly(e.nativeEvent) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "s") return;
    e.preventDefault();
    if (!design.plan && !design.planning && !design.outcome) openReview();
  };

  return (
    <div data-db-designer className="flex flex-col flex-1 min-h-0" onKeyDown={onKeyDown}>
      <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
        <DraftInput
          label={t("database.design.tableName")}
          value={draft.name}
          placeholder={t("database.design.placeholder.table")}
          className="max-w-56"
          onChange={(name) => edit((d) => ({ ...d, name }))}
        />
        <DraftInput
          label={head("comment")}
          value={draft.comment ?? ""}
          lock={commentLock}
          placeholder={t("database.design.placeholder.comment")}
          className="flex-1"
          onChange={(comment) => edit((d) => ({ ...d, comment: blankToNull(comment) }))}
        />
        {!!count && (
          <span className="shrink-0 text-xs font-semibold tabular-nums whitespace-nowrap text-(--t-status-warning)" role="status">
            {t("database.workspace.edit.changes", { count, n: formatNumber(count) })}
          </span>
        )}
        <EditButton
          data-design-discard
          icon="lucide:x"
          label={t("database.workspace.edit.discard")}
          block={applying ? t("database.workspace.edit.applying") : null}
          onClick={() => discard(tabId)}
        />
        <EditButton
          data-design-review
          variant="accent"
          icon="lucide:file-check"
          label={t("database.design.reviewApply")}
          title={t("database.design.reviewTip", { keys: `${primaryModifierLabel("s")}+S` })}
          block={blocked}
          onClick={openReview}
        />
      </div>
      <div className={detailsScroll("table")}>
        <DesignerColumns draft={draft} details={details} engine={engine} edit={edit} issues={issues} commentLock={commentLock} />
        <DesignerKeys draft={draft} engine={engine} edit={edit} issues={issues} tables={tables} />
        <DesignerIndexes draft={draft} edit={edit} issues={issues} />
        {triggers.length > 0 && <DetailSections layout="table" sections={[triggersSection(t, triggers)]} label={(key) => t(`database.table.${key}`)} />}
      </div>
      <DesignReview sessionId={sessionId} tabId={tabId} database={tab.database} session={session} connection={connection} design={design} />
    </div>
  );
}
