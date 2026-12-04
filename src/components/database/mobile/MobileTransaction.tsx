import { useState } from "react";
import { useTranslation } from "react-i18next";
import { activityOf, type DbSessionState } from "@/stores/databaseStore";
import { activityLabel, useTransactionControls } from "../shared/useTransactionControls";
import { BAR_BUTTON, BottomBar, ChipButton, ChoiceSheet, explainOr } from "./MobileControls";

type Props = { sessionId: string; session: DbSessionState; connected: boolean; onLocked: (reason: string) => void };

export function TransactionModeChip({ sessionId, session, readOnly, connected, onLocked }: Props & { readOnly: boolean }) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  const { modes, mode, modeLock } = useTransactionControls(sessionId, session, { readOnly, connected });
  return (
    <>
      <ChipButton
        icon={mode.icon}
        ariaLabel={mode.label}
        title={modeLock ?? mode.hint}
        className="h-10 px-3 rounded-full"
        disabled={!!modeLock}
        onClick={explainOr(modeLock, onLocked, () => setPicking(true))}
      />
      {picking && (
        <ChoiceSheet
          title={t("database.transaction.mode.label")}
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
  const { endings, endLock, open, others } = useTransactionControls(sessionId, session, { connected });
  if (open === null && others === 0) return null;
  const ending = session.ending && activityOf(session);
  const status = [
    ending ? activityLabel(t, ending) : open !== null && t("database.transaction.open", { count: open }),
    others > 0 && t("database.transaction.others", { count: others }),
  ].filter(Boolean).join(" · ");
  return (
    <BottomBar attr="mobile-db-transaction" status={status} className="mt-auto">
      {open !== null && [...endings].reverse().map((end) => (
        <button
          key={end.key}
          type="button"
          data-mobile-db-transaction-end={end.key}
          aria-disabled={!!endLock || undefined}
          className={end.commit ? BAR_BUTTON.primary : BAR_BUTTON.secondary}
          style={end.commit ? undefined : { color: end.color }}
          onClick={explainOr(endLock, onLocked, end.run)}
        >
          {end.label}
        </button>
      ))}
    </BottomBar>
  );
}
