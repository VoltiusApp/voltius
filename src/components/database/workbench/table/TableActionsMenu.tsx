// "⋯" menu of a table tab: refresh, copy name, rename, duplicate, truncate and
// drop. Every write shows its SQL first; production asks for the typed name.
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { qualifiedName, tableActionStatements } from "@/lib/database/metadata";
import type { ObjectRef, TableAction } from "@/lib/database/types";
import { invalidateCatalog } from "@/stores/databaseCatalogStore";
import { useDatabaseWorkbench, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { closeTabsNow } from "../closeGuard";
import { notify } from "../results/notify";
import { ToolButton } from "../results/ToolButton";
import { objectTitle } from "../tabModel";
import { ConfirmSqlModal } from "../ConfirmSqlModal";
import { openObjectTab } from "./tableNavigation";
import { copyText, displayName, errorText, isProduction, runStatements } from "./tableSupport";
import { denseInputClass } from "./TableUi";
import { useUnsaved } from "./unsavedRegistry";

type ActionKind = TableAction["kind"];

interface Props {
  session: WorkbenchSession;
  tabId: string;
  object: ObjectRef;
  defaultSchema?: string;
  /** Re-reads metadata of this object. */
  onRefresh: () => void;
  /** Rows changed outside the grid (truncate). */
  onDataChanged: () => void;
}

export function TableActionsMenu({ session, tabId, object, defaultSchema, onRefresh, onDataChanged }: Props) {
  const { t } = useTranslation();
  const menu = useContextMenu();
  const button = useRef<HTMLButtonElement>(null);
  const [dialog, setDialog] = useState<ActionKind | null>(null);
  const unsaved = useUnsaved(tabId);
  const unsavedRows = useUnsaved(tabId, "data");
  const isTable = object.kind === "table";
  const isView = object.kind === "view" || object.kind === "materialized-view";
  const canWrite = session.writable && (isTable || isView);

  /**
   * Rename reopens the tab under the new name (pending row edits and design
   * drafts would be lost); truncate reloads the rows the edits point at.
   * Both wait until the user applied or discarded that work.
   */
  const blockedBy = (kind: ActionKind): string | null => {
    if (!canWrite) return t("database.table.actions.readOnly");
    if ((kind === "rename" && unsaved) || (kind === "truncate" && unsavedRows))
      return t("database.table.actions.finishPending");
    return null;
  };

  const action = (kind: ActionKind, icon: string, danger = false): ContextMenuItem => {
    const reason = blockedBy(kind);
    return {
      label: t("database.table.actions." + kind),
      icon,
      danger,
      onClick: () => setDialog(kind),
      ...(reason === null ? {} : { disabledReason: reason }),
    };
  };

  const items: ContextMenuItem[] = [
    { label: t("database.table.actions.refresh"), icon: "lucide:refresh-cw", onClick: onRefresh },
    { label: t("database.table.actions.copyName"), icon: "lucide:copy", onClick: () => void copyText(qualifiedName(session.engine, object)) },
    ...(isTable || isView ? [{ ...action("rename", "lucide:pencil"), divider: true }] : []),
    ...(isTable ? [action("duplicate", "lucide:copy-plus"), action("truncate", "lucide:eraser", true)] : []),
    ...(isTable || isView ? [action("drop", "lucide:trash-2", true)] : []),
  ];

  const done = (kind: ActionKind, to: string) => {
    invalidateCatalog(session.id, object.schema);
    const store = useDatabaseWorkbench.getState();
    if (kind === "drop") closeTabsNow(session.id, [tabId]);
    else if (kind === "rename") {
      const renamed = { ...object, name: to };
      store.updateTab(session.id, tabId, { object: renamed, title: objectTitle(renamed, defaultSchema) });
    } else if (kind === "duplicate") openObjectTab(session.id, { ...object, name: to }, { defaultSchema });
    else onDataChanged();
    setDialog(null);
    notify(t("database.table.actions.done." + kind, { name: displayName(object) }));
  };

  return (
    <>
      <ToolButton
        ref={button}
        icon="lucide:ellipsis"
        label={t("database.table.actions.menu")}
        aria-haspopup="menu"
        aria-expanded={menu.pos !== null}
        onClick={() => {
          if (menu.pos) return menu.close();
          const rect = button.current?.getBoundingClientRect();
          if (rect) menu.openAt({ left: rect.right - 200, bottom: rect.bottom });
        }}
      />
      {menu.pos && <ContextMenu items={items} pos={menu.pos} onClose={menu.close} />}
      {dialog && (
        <ActionDialog session={session} object={object} kind={dialog} unsaved={unsaved} onDone={done} onCancel={() => setDialog(null)} />
      )}
    </>
  );
}

function buildAction(kind: ActionKind, to: string, withData: boolean): TableAction {
  if (kind === "rename") return { kind, to: to.trim() };
  if (kind === "duplicate") return { kind, to: to.trim(), withData };
  return { kind };
}

function ActionDialog({ session, object, kind, unsaved, onDone, onCancel }: {
  session: WorkbenchSession;
  object: ObjectRef;
  kind: ActionKind;
  /** The tab holds pending edits or a design draft that this action discards. */
  unsaved: boolean;
  onDone: (kind: ActionKind, to: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [to, setTo] = useState(kind === "duplicate" ? object.name + "_copy" : object.name);
  const [withData, setWithData] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsName = kind === "rename" || kind === "duplicate";
  const nameOk = !needsName || (to.trim() !== "" && to.trim() !== object.name);
  const preview = useMemo(() => {
    if (!nameOk) return { statements: [] as string[], error: null };
    try {
      return { statements: tableActionStatements(session.engine, object, buildAction(kind, to, withData)), error: null };
    } catch (e) {
      return { statements: [] as string[], error: errorText(e) };
    }
  }, [session.engine, object, kind, to, withData, nameOk]);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await runStatements(session, t("database.table.actions.label." + kind, { name: object.name }), preview.statements);
      onDone(kind, to.trim());
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <ConfirmSqlModal
      tone={kind === "drop" || kind === "truncate" ? "danger" : "primary"}
      title={t("database.table.actions.title." + kind, { name: displayName(object) })}
      message={t("database.table.actions.message." + kind)}
      statements={preview.statements}
      confirmLabel={t("database.table.actions.confirm." + kind)}
      typeToConfirm={isProduction(session) ? object.name : undefined}
      canConfirm={nameOk && !preview.error}
      busy={busy}
      error={error ?? preview.error}
      onConfirm={() => void confirm()}
      onCancel={onCancel}
    >
      {unsaved && kind !== "duplicate" && (
        <p role="alert" className="text-xs text-(--t-status-warning)">{t("database.table.actions.discardsUnsaved")}</p>
      )}
      {needsName && (
        <label className="flex flex-col gap-1 text-xs text-(--t-text-secondary)">
          {t("database.table.actions.newName")}
          <input autoFocus value={to} onChange={(e) => setTo(e.target.value)} className={denseInputClass + " font-mono"} spellCheck={false} aria-label={t("database.table.actions.newName")} />
        </label>
      )}
      {kind === "duplicate" && (
        <label className="flex items-center gap-2 text-xs text-(--t-text-primary) cursor-pointer">
          <input type="checkbox" checked={withData} onChange={(e) => setWithData(e.target.checked)} />
          {t("database.table.actions.withData")}
        </label>
      )}
    </ConfirmSqlModal>
  );
}
