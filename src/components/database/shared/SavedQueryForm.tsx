import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import type { DbSessionState } from "@/stores/databaseStore";
import { savedQueryDetails, type SavedQueryDetails } from "@/lib/database/savedQueries";
import { formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { Pills, type PillOption } from "@/components/shared/Pills";
import { MobileSegmentedButtons } from "@/components/mobile/MobileSegmentedButtons";
import { useSavedQueryWrites, type QueryFormTarget } from "./QueryLibrary";
import { reasonTitle } from "@/components/shared/greyed";

type Scope = "host" | "all";

export const savedQueryFormTitle = (t: ReturnType<typeof useTranslation>["t"], target: QueryFormTarget) =>
  t(target.snippet ? "database.saved.form.editTitle" : "database.saved.save");

export function SavedQueryForm({ sessionId, session, connection, target, mobile = false, onDone }: {
  sessionId: string; session: DbSessionState; connection: Connection; target: QueryFormTarget; mobile?: boolean; onDone: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const { tab, create, edit } = useSavedQueryWrites(sessionId, session, connection);
  const [details, setDetails] = useState<SavedQueryDetails>(() =>
    target.snippet ? savedQueryDetails(target.snippet) : { name: tab.name, description: "", global: false });
  const set = (change: Partial<SavedQueryDetails>) => setDetails((d) => ({ ...d, ...change }));
  const named = !!details.name.trim();
  const submit = async () => {
    if (!named) return;
    await (target.snippet ? edit(target.snippet, details) : create(details));
    onDone();
  };
  const scopes: PillOption<Scope>[] = [
    { value: "host", label: t("database.saved.form.thisHost") },
    { value: "all", label: t("database.saved.form.allHosts") },
  ];
  const scope: Scope = details.global ? "all" : "host";
  const pickScope = (v: Scope) => set({ global: v === "all" });
  const button = mobile ? "flex-1 h-12 rounded-full text-sm font-medium" : "h-8 px-3 rounded-lg text-xs font-medium";

  return (
    <form
      data-db-saved-form={target.snippet ? "edit" : "new"}
      data-mobile-edit-form={mobile ? "saved-query" : undefined}
      className={`flex flex-col ${mobile ? "gap-4 px-4 pb-4" : "gap-3 p-3"}`}
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
    >
      <div>
        <label htmlFor={`${id}-name`} className={formLabelClass} style={formLabelStyle}>{t("snippets.form.nameLabel")}</label>
        <input
          id={`${id}-name`}
          autoFocus={!mobile}
          required
          maxLength={120}
          value={details.name}
          className={formInputClass}
          style={formInputStyle}
          onChange={(e) => set({ name: e.target.value })}
        />
      </div>
      <div>
        <label htmlFor={`${id}-description`} className={formLabelClass} style={formLabelStyle}>{t("snippets.form.descriptionLabel")}</label>
        <textarea
          id={`${id}-description`}
          rows={3}
          value={details.description}
          placeholder={t("database.saved.form.descriptionPlaceholder")}
          className={`${formInputClass} resize-none`}
          style={formInputStyle}
          onChange={(e) => set({ description: e.target.value })}
        />
      </div>
      <div>
        <span className={formLabelClass} style={formLabelStyle}>{t("database.saved.form.scope")}</span>
        {mobile ? (
          <MobileSegmentedButtons<Scope> label={t("database.saved.form.scope")} attr="db-saved-scope" options={scopes} value={scope} onChange={pickScope} />
        ) : (
          <Pills<Scope> options={scopes} value={scope} onChange={pickScope} />
        )}
      </div>
      <div className={`flex gap-2 ${mobile ? "pt-2" : "justify-end pt-1"}`}>
        <button type="button" className={`btn btn-secondary ${button}`} onClick={onDone}>{t("common.action.cancel")}</button>
        <button
          type="submit"
          disabled={!named}
          {...reasonTitle(!named && t("database.saved.form.nameRequired"))}
          className={`btn btn-primary ${button}`}
        >
          {t(target.snippet ? "common.action.save" : "database.saved.save")}
        </button>
      </div>
    </form>
  );
}
