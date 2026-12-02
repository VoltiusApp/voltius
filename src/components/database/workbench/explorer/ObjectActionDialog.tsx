// Rename, duplicate, truncate and drop from the explorer: ask for a name where
// needed, preview the generated SQL, require the object name to be typed on
// production connections, run it and refresh the catalog.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Checkbox } from "@/components/shared/Checkbox";
import { appToast } from "@/services/appToast";
import type { ObjectRef, TableAction } from "@/lib/database/types";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { ConfirmSqlModal } from "../ConfirmSqlModal";
import { PromptModal } from "../PromptModal";
import { hasUnsavedChanges } from "../table/unsavedRegistry";
import { actionStatements, errorText, forgetObject, runStatements } from "./objectActions";
import type { ObjectDialogKind } from "./objectMenu";

export interface ObjectDialogState {
  kind: ObjectDialogKind;
  ref: ObjectRef;
}

function toAction(kind: ObjectDialogKind, to: string, withData: boolean): TableAction {
  if (kind === "rename") return { kind, to };
  if (kind === "duplicate") return { kind, to, withData };
  return { kind };
}

/** Rename and drop close the object's tabs; true when one of them holds unsaved work. */
function closesUnsavedTab(session: WorkbenchSession, ref: ObjectRef, kind: ObjectDialogKind): boolean {
  if (kind !== "rename" && kind !== "drop") return false;
  return session.tabs.some(
    (tab) =>
      tab.kind === "table" &&
      tab.object.schema === ref.schema &&
      tab.object.name === ref.name &&
      tab.object.kind === ref.kind &&
      hasUnsavedChanges(tab.id),
  );
}

function planStatements(session: WorkbenchSession, ref: ObjectRef, action: TableAction) {
  try {
    return { statements: actionStatements(session, ref, action), error: null };
  } catch (error) {
    return { statements: [] as string[], error: errorText(error) };
  }
}

export function ObjectActionDialog({
  session,
  state,
  onClose,
}: {
  session: WorkbenchSession;
  state: ObjectDialogState;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { kind, ref } = state;
  const needsName = kind === "rename" || kind === "duplicate";
  const [name, setName] = useState<string | null>(needsName ? null : "");
  const [withData, setWithData] = useState(true);
  const [busy, setBusy] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const plan = useMemo(
    () => (name === null ? null : planStatements(session, ref, toAction(kind, name, withData))),
    [session, ref, kind, name, withData],
  );
  const kindLabel = t("database.shared.objectKind." + ref.kind);
  const vars = { kind: kindLabel, name: ref.name, to: name ?? "" };

  if (name === null)
    return (
      <PromptModal
        title={t("database.workbench.explorer.dialog." + kind + "Title", vars)}
        label={t("database.workbench.explorer.dialog.newName")}
        initialValue={kind === "duplicate" ? ref.name + "_copy" : ref.name}
        confirmLabel={t("database.workbench.explorer.dialog.preview")}
        validate={(value) => {
          if (!value.trim()) return "";
          return value.trim() === ref.name ? t("database.workbench.explorer.dialog.sameName") : null;
        }}
        onSubmit={setName}
        onCancel={onClose}
      >
        {kind === "duplicate" && (
          <Checkbox
            checked={withData}
            onChange={setWithData}
            label={t("database.workbench.explorer.dialog.withData")}
          />
        )}
      </PromptModal>
    );

  const destructive = kind === "truncate" || kind === "drop";
  const confirm = async () => {
    if (!plan) return;
    setBusy(true);
    setRunError(null);
    try {
      await runStatements(session, t("database.workbench.explorer.actions." + kind), plan.statements, ref.schema);
      if (kind === "drop" || kind === "rename") forgetObject(session.id, ref);
      appToast("success", t("database.workbench.explorer.dialog." + kind + "Done", vars));
      onClose();
    } catch (error) {
      setRunError(errorText(error));
      setBusy(false);
    }
  };
  return (
    <ConfirmSqlModal
      title={t("database.workbench.explorer.dialog." + kind + "Title", vars)}
      message={t("database.workbench.explorer.dialog." + kind + "Message", vars)}
      statements={plan?.statements ?? []}
      tone={destructive ? "danger" : "primary"}
      confirmLabel={t("database.workbench.explorer.actions." + kind)}
      typeToConfirm={session.environment === "production" && kind !== "duplicate" ? ref.name : undefined}
      busy={busy}
      error={plan?.error ?? runError}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      {closesUnsavedTab(session, ref, kind) && (
        <p role="alert" className="text-xs text-(--t-status-warning)">{t("database.table.actions.discardsUnsaved")}</p>
      )}
    </ConfirmSqlModal>
  );

}
