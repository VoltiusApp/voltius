import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { SavedConnection } from "@/lib/database/profiles";
import type { StatusTone } from "@/components/shared/statusSurface";
import { Notice } from "./fields";

export interface FormStatus {
  tone: StatusTone;
  text: string;
}

const Spinner = () => <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />;

export function FormFooter({
  busy,
  status,
  sqlite,
  editing,
  savesOnConnect,
  isNewSqlite,
  onSave,
  onTest,
  onDelete,
}: {
  busy: "save" | "connect" | "test" | null;
  status: FormStatus | null;
  sqlite: boolean;
  editing: SavedConnection | null;
  savesOnConnect: boolean;
  isNewSqlite: boolean;
  onSave: () => void;
  onTest: () => void;
  onDelete: (row: SavedConnection) => void;
}) {
  const { t } = useTranslation();
  const connectLabel = savesOnConnect
    ? t("database.connections.form.saveAndConnect")
    : isNewSqlite
      ? t("database.connections.form.chooseFile")
      : t("database.connections.form.connect");
  const secondary =
    "inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium border border-(--t-border) bg-(--t-bg-elevated) text-(--t-text-secondary) hover:text-(--t-text-primary) hover:border-(--t-border-hover) disabled:opacity-40 disabled:cursor-not-allowed transition-colors";
  return (
    <div className="shrink-0 border-t border-(--t-border) bg-(--t-bg-card) px-3 py-2.5 flex flex-col gap-2">
      {status && (
        <Notice tone={status.tone} role={status.tone === "error" ? "alert" : "status"}>
          {status.text}
        </Notice>
      )}
      <div className="flex items-center gap-1.5">
        {!sqlite && (
          <button
            type="button"
            className={secondary}
            disabled={!!busy}
            onClick={onTest}
            title={t("database.connections.form.testTitle")}
          >
            {busy === "test" ? <Spinner /> : <Icon icon="lucide:activity" width={13} />}
            {t("database.connections.form.test")}
          </button>
        )}
        {editing && (
          <button
            type="button"
            className={`${secondary} text-(--t-status-error)! px-2`}
            disabled={!!busy}
            aria-label={t("database.connections.form.delete")}
            title={t("database.connections.form.delete")}
            onClick={() => onDelete(editing)}
          >
            <Icon icon="lucide:trash-2" width={13} />
          </button>
        )}
        <span className="flex-1" />
        <button
          type="button"
          className={secondary}
          disabled={!!busy}
          onClick={onSave}
          title={t("database.connections.form.saveTitle")}
        >
          {busy === "save" && <Spinner />}
          {t("database.connections.form.save")}
        </button>
        <button
          type="submit"
          disabled={!!busy}
          title={t("database.connections.form.connectTitle")}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold bg-(--t-accent) text-(--t-on-accent) hover:bg-(--t-accent-hover) disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {busy === "connect" ? <Spinner /> : <Icon icon="lucide:plug" width={13} />}
          {connectLabel}
        </button>
      </div>
    </div>
  );
}
