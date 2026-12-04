import { useState } from "react";
import { useTranslation } from "react-i18next";
import { activityOf, type DbSessionState } from "@/stores/databaseStore";
import { activityLabel, useTransactionControls } from "../shared/useTransactionControls";
import { BottomBar, ChipButton, ChoiceSheet, explainOr } from "./MobileControls";

type Props = { sessionId: string; session: DbSessionState; connected: boolean; onLocked: (reason: string) => void };

export function TransactionModeChip({ sessionId, session, readOnly, connected, onLocked }: Props & { readOnly: boolean }) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  const { modes, mode, modeLock } = useTransactionControls(sessionId, session, { readOnly, connected });
  const title = t("database.transaction.mode.label");
  return (
    <>
      <ChipButton
        icon={mode.icon}
        label={mode.label}
        narrowLabel=""
        ariaLabel={title}
        className="h-10 px-3 rounded-full"
        disabled={!!modeLock}
        onClick={explainOr(modeLock, onLocked, () => setPicking(true))}
      />
      {picking && (
        <ChoiceSheet
          title={title}
          attr="mobile-db-commit-mode"
          options={modes.map((m) => ({ value: m.key, label: m.label, sublabel: m.hint }))}
          value={mode.key}
          onPick={(key) => modes.find((m) => m.key === key)?.pick()}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

export function TransactionBar({ sessionId, session, connected, onLocked }: Props) {
  const { t } = useTranslation();
  const { endings, endLock, open } = useTransactionControls(sessionId, session, { connected });
  if (open === null) return null;
  const ending = session.ending && activityOf(session);
  return (
    <BottomBar attr="mobile-db-transaction" status={ending ? activityLabel(t, ending) : t("database.transaction.open", { count: open })} className="mt-auto">
      {[...endings].reverse().map((end) => (
        <button
          key={end.key}
          type="button"
          data-mobile-db-transaction-end={end.key}
          aria-disabled={!!endLock || undefined}
          className={`btn ${end.commit ? "btn-primary px-5 font-medium" : "btn-secondary px-4"} shrink-0 h-12 rounded-full text-sm aria-disabled:opacity-50`}
          style={end.commit ? undefined : { color: end.color }}
          onClick={explainOr(endLock, onLocked, end.run)}
        >
          {end.label}
        </button>
      ))}
    </BottomBar>
  );
}
