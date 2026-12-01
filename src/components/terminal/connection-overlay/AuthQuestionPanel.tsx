import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { DecisionPanel } from "./DecisionPanel";
import type { AuthPromptEvent } from "@/services/authPrompt";

/** A server's sign-in questions (a verification code, a password it was not given), answered by the user. */
export function AuthQuestionPanel({
  event,
  fillCode,
  onSubmit,
  onCancel,
}: {
  event: AuthPromptEvent;
  /** Set when a TOTP secret is stored for this host: fills the code question. */
  fillCode: (() => Promise<string>) | null;
  onSubmit: (answers: string[]) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [answers, setAnswers] = useState<string[]>(() => event.prompts.map(() => ""));
  const [filling, setFilling] = useState(false);
  const codeIndex = event.prompts.findIndex((p) => p.kind === "code");
  const complete = answers.every((a) => a.length > 0);
  const set = (i: number, value: string) => setAnswers((prev) => prev.map((a, j) => (j === i ? value : a)));
  const asker =
    event.hop.jump_index === null
      ? t("terminal.overlay.authQuestion.host", { host: event.hop.host })
      : t("terminal.overlay.authQuestion.jumpHost", { host: event.hop.host });

  const insertCode = async () => {
    if (!fillCode || codeIndex < 0) return;
    setFilling(true);
    try {
      set(codeIndex, await fillCode());
    } finally {
      setFilling(false);
    }
  };

  return (
    <DecisionPanel
      tone="secure"
      icon={<Icon icon="lucide:shield-question" width={14} className="text-(--t-text-dim) shrink-0" />}
      title={t("terminal.overlay.authQuestion.title")}
      description={event.instruction.trim() || asker}
      actions={[
        { label: t("terminal.overlay.authQuestion.submit"), disabled: !complete, onClick: () => onSubmit(answers) },
        { label: t("common.action.cancel"), variant: "ghost", dismisses: true, onClick: onCancel },
      ]}
    >
      <form
        className="w-full flex flex-col gap-2 text-left"
        onSubmit={(e) => {
          e.preventDefault();
          if (complete) onSubmit(answers);
        }}
      >
        {event.prompts.map((p, i) => (
          <label key={i} className="flex flex-col gap-1 text-xs text-(--t-text-secondary)">
            <span>{p.text}</span>
            <input
              aria-label={p.text}
              type={p.echo ? "text" : "password"}
              value={answers[i]}
              onChange={(e) => set(i, e.target.value)}
              autoFocus={i === 0}
              autoComplete={p.kind === "code" ? "one-time-code" : "off"}
              inputMode={p.kind === "code" ? "numeric" : undefined}
              className="w-full px-3 py-2 rounded-lg text-sm outline-hidden bg-(--t-bg-base) border border-(--t-border) text-(--t-text-primary) focus:border-(--t-accent)"
            />
          </label>
        ))}
        {fillCode && codeIndex >= 0 && (
          <button
            type="button"
            onClick={() => void insertCode()}
            disabled={filling}
            className="self-start inline-flex items-center gap-1.5 text-xs text-(--t-accent) hover:underline disabled:opacity-50"
          >
            <Icon icon="lucide:key-round" width={12} />
            {t("terminal.overlay.authQuestion.insertCode")}
          </button>
        )}
        <button type="submit" hidden />
      </form>
    </DecisionPanel>
  );
}
