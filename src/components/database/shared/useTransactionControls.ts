import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  activeTransaction, openTransactionCount, transactionLocks, transactionNames, useDatabaseStore, type DbActivity, type DbSessionState,
} from "@/stores/databaseStore";
import { formatNumber } from "@/utils/localeFormat";

const MODES = [
  { manual: false, key: "auto", icon: "lucide:zap" },
  { manual: true, key: "manual", icon: "lucide:hand" },
] as const;

const ENDINGS = [
  { commit: true, key: "commit", icon: "lucide:check", color: "var(--t-accent)" },
  { commit: false, key: "rollback", icon: "lucide:undo-2", color: "var(--t-status-error)" },
] as const;

export type TransactionMode = { key: "auto" | "manual"; manual: boolean; icon: string; label: string; hint: string; current: boolean; pick: () => void };
export type TransactionEnding = {
  commit: boolean; key: "commit" | "rollback"; icon: string; color: string; label: string; lock: string | undefined; run: () => void;
};

export type TransactionControls = {
  modes: TransactionMode[];
  mode: TransactionMode;
  modeLock: string | undefined;
  endings: TransactionEnding[];
  open: { label: string; title: string } | null;
  others: { label: string; title: string } | null;
};

export function activityLabel(t: TFunction, a: DbActivity): string {
  return a.kind === "exporting"
    ? t("database.activity.exporting", { table: a.table, rows: formatNumber(a.rows), count: a.rows })
    : t(`database.activity.${a.kind}`);
}

export function useTransactionControls(
  sessionId: string, session: DbSessionState, { readOnly = false, connected }: { readOnly?: boolean; connected: boolean },
): TransactionControls {
  const { t } = useTranslation();
  const setManualCommit = useDatabaseStore((s) => s.setManualCommit);
  const endTransaction = useDatabaseStore((s) => s.endTransaction);
  const locks = transactionLocks(session, { readOnly, connected });
  const open = activeTransaction(session);
  const others = openTransactionCount(session) - (open === null ? 0 : 1);
  const names = transactionNames(session);
  const reason = (key: string | null) => (key ? t(key) : undefined);
  const modes = MODES.map((m) => ({
    key: m.key,
    manual: m.manual,
    icon: m.icon,
    label: t(`database.transaction.mode.${m.key}`),
    hint: t(`database.transaction.mode.${m.key}Hint`),
    current: m.manual === session.manualCommit,
    pick: () => setManualCommit(sessionId, m.manual),
  }));
  return {
    modes,
    mode: modes.find((m) => m.current) ?? modes[0],
    modeLock: reason(locks.mode),
    endings: ENDINGS.map((e) => ({
      ...e,
      label: t(`database.transaction.${e.key}`),
      lock: reason(e.commit ? locks.commit : locks.end),
      run: () => void endTransaction(sessionId, e.commit),
    })),
    open: open && {
      label: open.failed ? t("database.transaction.failed") : t("database.transaction.open", { count: open.statements }),
      title: names.active,
    },
    others: others > 0 ? { label: t("database.transaction.others", { count: others }), title: names.others } : null,
  };
}
