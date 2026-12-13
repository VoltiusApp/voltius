import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { activityOf, type DbSessionState } from "@/stores/databaseStore";
import { activityLabel, useTransactionControls } from "../shared/useTransactionControls";
import { tapOrExplain } from "@/components/mobile/tapOrExplain";
import { BAR_BUTTON, BottomBar, ChipButton, ChoiceSheet } from "./MobileControls";
import { reasonTitle } from "@/components/shared/greyed";

type StatusPart = { label: string; title?: string };

type Props = { sessionId: string; session: DbSessionState; connected: boolean };

export function TransactionModeChip({ sessionId, session, readOnly, connected }: Props & { readOnly: boolean }) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  const { modes, mode, modeLock } = useTransactionControls(sessionId, session, { readOnly, connected });
  return (
    <>
      <ChipButton
        icon={mode.icon}
        ariaLabel={mode.label}
        {...reasonTitle(modeLock, mode.hint)}
        className="h-10 px-3 rounded-full"
        disabled={!!modeLock}
        onClick={tapOrExplain(modeLock, () => setPicking(true))}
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

export function TransactionBar({ sessionId, session, connected }: Props) {
  const { t } = useTranslation();
  const { endings, open, others } = useTransactionControls(sessionId, session, { connected });
  if (!open && !others) return null;
  const ending = session.ending && activityOf(session);
  const candidates: (StatusPart | null)[] = [
    ending ? { label: activityLabel(t, ending), title: open?.title } : open,
    others,
  ];
  const parts = candidates.filter((part): part is StatusPart => part !== null);
  const status = parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && " · "}
      <span title={part.title}>{part.label}</span>
    </Fragment>
  ));
  return (
    <BottomBar attr="mobile-db-transaction" status={status} className="mt-auto">
      {open && [...endings].reverse().map((end) => (
        <button
          key={end.key}
          type="button"
          data-mobile-db-transaction-end={end.key}
          aria-disabled={!!end.lock || undefined}
          className={end.commit ? BAR_BUTTON.primary : BAR_BUTTON.secondary}
          style={end.commit ? undefined : { color: end.color }}
          onClick={tapOrExplain(end.lock, end.run)}
        >
          {end.label}
        </button>
      ))}
    </BottomBar>
  );
}
