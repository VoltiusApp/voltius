import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { LoginScript, LoginScriptSource } from "@/types";
import { MAX_LOGIN_SCRIPT_FIELD_LENGTH, MAX_LOGIN_SCRIPTS, loginScriptIssue } from "@/services/loginScripts";
import type { LoginSecrets } from "@/services/loginSecrets";
import { FormSelect } from "@/components/shared/FormSelect";
import { SlideOverHeader, DashedAddButton } from "@/components/shared/slideOver";
import { SecretInput } from "@/components/shared/vaultObjectForm";
import { formInputClass, formInputStyle } from "@/components/shared/Panel";

/** The sessions that run automatic answers. */
export type LoginScriptsProtocol = "ssh" | "telnet" | "serial";

const PURPOSE = {
  ssh: "connections.loginScripts.purpose",
  telnet: "connections.loginScripts.purposeTelnet",
  serial: "connections.loginScripts.purposeSerial",
} as const;

type SendChoice = "text" | LoginScriptSource;

/** A serial host has no user name or password of its own. */
const CHOICES: Record<LoginScriptsProtocol, readonly SendChoice[]> = {
  ssh: ["text", "username", "password", "secret", "enter"],
  telnet: ["text", "username", "password", "secret", "enter"],
  serial: ["text", "secret", "enter"],
};

interface SecretProps {
  secrets: LoginSecrets;
  onSecret: (scriptId: string, secret: string) => void;
  /** False while the stored secrets aren't known, or can't be saved here. */
  secretsReady: boolean;
  secretsNote?: "secretTeam" | "secretUnavailable";
}

interface Props extends SecretProps {
  protocol: LoginScriptsProtocol;
  scripts: LoginScript[];
  onChange: (scripts: LoginScript[]) => void;
  onBack: () => void;
}

export default function LoginScriptsPanel({ protocol, scripts, onChange, onBack, ...secretProps }: Props) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col h-full overflow-hidden bg-(--t-bg-card)">
      <SlideOverHeader icon="lucide:scroll-text" title={t("connections.loginScripts.title")} onBack={onBack} />
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-2">
        <p className="text-xs text-(--t-text-primary)">{t(PURPOSE[protocol])}</p>
        <p className="text-xs text-(--t-text-dim) pb-1">{t("connections.loginScripts.hint")}</p>
        {scripts.map((script) => (
          <LoginScriptRow
            key={script.id}
            script={script}
            choices={CHOICES[protocol]}
            onChange={(patch) => onChange(scripts.map((s) => (s.id === script.id ? { ...s, ...patch } : s)))}
            onRemove={() => onChange(scripts.filter((s) => s.id !== script.id))}
            {...secretProps}
          />
        ))}
        <DashedAddButton
          disabled={scripts.length >= MAX_LOGIN_SCRIPTS}
          onClick={() => onChange([...scripts, { id: crypto.randomUUID(), expect: "", send: "" }])}
        >
          {t("connections.loginScripts.add")}
        </DashedAddButton>
      </div>
    </div>
  );
}

function LoginScriptRow({ script, choices, onChange, onRemove, secrets, onSecret, secretsReady, secretsNote }: SecretProps & {
  script: LoginScript;
  choices: readonly SendChoice[];
  onChange: (patch: Partial<LoginScript>) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  const issue = loginScriptIssue(script);
  const choice: SendChoice = script.source ?? "text";
  // A choice this protocol lacks stays listed while a row still has it.
  const offered = choices.includes(choice) ? choices : [...choices, choice];

  const pick = (next: SendChoice) => {
    // A password typed as text so far moves into the encrypted field.
    if (next === "secret" && script.send && secretsReady) onSecret(script.id, script.send);
    onChange({ source: next === "text" ? undefined : next, send: "" });
  };

  const textField = (field: "expect" | "send") => (
    <label className="block space-y-1">
      <span className="block text-xs text-(--t-text-dim)">{t(`connections.loginScripts.${field}Label`)}</span>
      <input
        className={`${formInputClass} font-mono text-xs`}
        style={formInputStyle}
        value={script[field]}
        onChange={(e) => onChange({ [field]: e.target.value })}
        aria-invalid={(field === "expect" && issue !== null) || undefined}
        maxLength={MAX_LOGIN_SCRIPT_FIELD_LENGTH}
        placeholder={t(`connections.loginScripts.${field}Placeholder`)}
        spellCheck={false}
      />
    </label>
  );

  return (
    <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-(--t-bg-elevated) border border-(--t-border)">
      <div className="flex-1 min-w-0 space-y-2">
        {textField("expect")}
        {issue && <p className="text-xs text-(--t-status-error)">{t(`connections.loginScripts.issue.${issue}`)}</p>}
        <FormSelect
          compact
          value={choice}
          options={offered.map((value) => ({
            value,
            // The name itself for one a newer version saved.
            label: t(`connections.loginScripts.source.${value}`, { defaultValue: value }),
            ...(value === "secret" && !secretsReady && {
              disabled: true,
              disabledTitle: secretsNote && t(`connections.loginScripts.${secretsNote}`),
            }),
          }))}
          onChange={(value) => pick(value as SendChoice)}
          ariaLabel={t("connections.loginScripts.sourceLabel")}
        />
        {choice === "text" && textField("send")}
        {choice === "secret" && (
          <label className="block space-y-1">
            <span className="block text-xs text-(--t-text-dim)">{t("connections.loginScripts.sendLabel")}</span>
            <SecretInput
              value={secretsReady ? secrets.get(script.id) ?? "" : ""}
              onChange={(secret) => onSecret(script.id, secret)}
              placeholder="••••••••"
              show={show}
              onToggleShow={() => setShow((v) => !v)}
              autoComplete="off"
              disabled={!secretsReady}
            />
            {secretsNote && <span className="block text-xs text-(--t-text-dim)">{t(`connections.loginScripts.${secretsNote}`)}</span>}
          </label>
        )}
      </div>
      <button
        type="button"
        onClick={onRemove}
        className="text-(--t-text-dim) hover:text-red-400 transition-colors shrink-0"
        aria-label={t("connections.loginScripts.remove")}
      >
        <Icon icon="lucide:x" width={14} />
      </button>
    </div>
  );
}
