import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { quitApp } from "@/services/appQuit";
import { closeSessionTabs, hasOpenTransaction } from "@/services/closeSession";
import { openTransactionCount, transactionDatabaseNames, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { useTransactionCloseStore } from "@/stores/transactionCloseStore";

const summary = (sessions: Record<string, DbSessionState>, pending: string[] | null): { count: number; database: string } => {
  const open = (pending ?? []).map((id) => sessions[id]).filter((s): s is DbSessionState => s !== undefined && openTransactionCount(s) > 0);
  return { count: open.reduce((n, s) => n + openTransactionCount(s), 0), database: transactionDatabaseNames(open) };
};

export function TransactionCloseConfirm() {
  const { t } = useTranslation();
  const { pending, quit, drop, clear } = useTransactionCloseStore();
  const { count, database } = useDatabaseStore(useShallow((s) => summary(s.sessions, pending)));

  useEffect(() => {
    if (!pending) return;
    const stale = pending.filter((id) => !hasOpenTransaction(id));
    if (stale.length === 0) return;
    drop(stale);
    if (!quit) closeSessionTabs(stale);
    else if (stale.length === pending.length) void quitApp();
  }, [pending, quit, count, drop]);

  if (!pending || count === 0) return null;
  return (
    <ConfirmModal
      tone="warning"
      icon="lucide:triangle-alert"
      title={t("database.transaction.close.title")}
      message={t("database.transaction.close.message", { count, database })}
      confirmLabel={t(quit ? "database.transaction.close.quit" : "database.transaction.close.confirm")}
      onCancel={clear}
      onConfirm={() => {
        if (quit) void quitApp();
        else closeSessionTabs(pending, { force: true });
        clear();
      }}
    />
  );
}
