import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { closeSessionTabs } from "@/services/closeSession";
import { openTransactionCount, transactionDatabaseNames, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { useTransactionCloseStore } from "@/stores/transactionCloseStore";

export function TransactionCloseConfirm() {
  const { t } = useTranslation();
  const pending = useTransactionCloseStore((s) => s.pending);
  const clear = useTransactionCloseStore((s) => s.clear);
  const sessions = useDatabaseStore((s) => s.sessions);
  if (!pending) return null;
  const open = pending.map((id) => sessions[id]).filter((s): s is DbSessionState => s !== undefined);
  const count = open.reduce((n, s) => n + openTransactionCount(s), 0);
  return (
    <ConfirmModal
      tone="warning"
      icon="lucide:triangle-alert"
      title={t("database.transaction.close.title")}
      message={t("database.transaction.close.message", { count, database: transactionDatabaseNames(open) })}
      confirmLabel={t("database.transaction.close.confirm")}
      onCancel={clear}
      onConfirm={() => {
        closeSessionTabs(pending, { force: true });
        clear();
      }}
    />
  );
}
