import { useTranslation } from "react-i18next";
import type { DatabaseEngine } from "@/types";
import type { DbRestoreOptions } from "@/services/database";
import { SERVER_LEVEL } from "@/stores/databaseStore";
import { useDatabaseRestoreStore, type RestoreState } from "@/stores/databaseRestoreStore";
import { FormSelect } from "@/components/shared/FormSelect";
import { formatNumber } from "@/utils/localeFormat";
import { ToolNote, ToolOption, ToolOptionRow } from "../shared/ToolFrame";

export function RestoreOptions({ tabId, engine, state, options, busy }: {
  tabId: string; engine: DatabaseEngine; state: RestoreState; options: DbRestoreOptions; busy: string | undefined;
}) {
  const { t } = useTranslation();
  const setSettings = useDatabaseRestoreStore((s) => s.setSettings);
  const managed = state.preview?.managesTransactions;
  const onError = t("database.restore.onError");
  return (
    <>
      <ToolOption
        data-restore-option="transaction"
        checked={options.transaction}
        label={t("database.restore.transaction")}
        hint={t("database.restore.transactionHint")}
        reason={busy ?? (managed != null ? t("database.restore.managesTransactions", { n: formatNumber(managed) }) : undefined)}
        onChange={(transaction) => setSettings(tabId, { transaction })}
      />
      {options.transaction && SERVER_LEVEL.has(engine) && <ToolNote data-restore-note="implicit-commit">{t("database.restore.implicitCommit")}</ToolNote>}
      <ToolOptionRow label={onError}>
        <FormSelect
          className="w-56 max-w-[60%]"
          title={onError}
          ariaLabel={onError}
          disabled={!!busy}
          tooltip={busy}
          value={options.stopOnError ? "stop" : "continue"}
          options={[
            { value: "stop", label: t("database.restore.stop") },
            { value: "continue", label: t("database.restore.continue") },
          ]}
          onChange={(v) => setSettings(tabId, { stopOnError: v === "stop" })}
        />
      </ToolOptionRow>
      {options.transaction && !options.stopOnError && engine === "postgres" && (
        <ToolNote data-restore-note="savepoint">{t("database.restore.savepoint")}</ToolNote>
      )}
    </>
  );
}
