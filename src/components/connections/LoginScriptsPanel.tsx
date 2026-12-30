import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { LoginScript } from "@/types";
import { MAX_LOGIN_SCRIPT_FIELD_LENGTH, MAX_LOGIN_SCRIPTS, isValidLoginScriptExpect } from "@/services/loginScripts";
import { SlideOverHeader, DashedAddButton } from "@/components/shared/slideOver";
import { formInputClass, formInputStyle } from "@/components/shared/Panel";

/** The sessions that run automatic answers. */
export type LoginScriptsProtocol = "ssh" | "telnet" | "serial";

const PURPOSE = {
  ssh: "connections.loginScripts.purpose",
  telnet: "connections.loginScripts.purposeTelnet",
  serial: "connections.loginScripts.purposeSerial",
} as const;

interface Props {
  protocol: LoginScriptsProtocol;
  scripts: LoginScript[];
  onChange: (scripts: LoginScript[]) => void;
  onBack: () => void;
}

const FIELDS = ["expect", "send"] as const;

export default function LoginScriptsPanel({ protocol, scripts, onChange, onBack }: Props) {
  const { t } = useTranslation();
  const update = (id: string, patch: Partial<LoginScript>) =>
    onChange(scripts.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  return (
    <div className="flex flex-col h-full overflow-hidden bg-(--t-bg-card)">
      <SlideOverHeader icon="lucide:scroll-text" title={t("connections.loginScripts.title")} onBack={onBack} />
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-2">
        <p className="text-xs text-(--t-text-primary)">{t(PURPOSE[protocol])}</p>
        <p className="text-xs text-(--t-text-dim) pb-1">{t("connections.loginScripts.hint")}</p>
        {scripts.map((script) => {
          const invalid = !isValidLoginScriptExpect(script.expect);
          return (
            <div key={script.id} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-(--t-bg-elevated) border border-(--t-border)">
              <div className="flex-1 min-w-0 space-y-2">
                {FIELDS.map((field) => (
                  <label key={field} className="block space-y-1">
                    <span className="block text-xs text-(--t-text-dim)">{t(`connections.loginScripts.${field}Label`)}</span>
                    <input
                      className={`${formInputClass} font-mono text-xs`}
                      style={formInputStyle}
                      value={script[field]}
                      onChange={(e) => update(script.id, { [field]: e.target.value })}
                      aria-invalid={(field === "expect" && invalid) || undefined}
                      maxLength={MAX_LOGIN_SCRIPT_FIELD_LENGTH}
                      placeholder={t(`connections.loginScripts.${field}Placeholder`)}
                      spellCheck={false}
                    />
                  </label>
                ))}
                {invalid && <p className="text-xs text-(--t-status-error)">{t("connections.loginScripts.invalidRegex")}</p>}
              </div>
              <button
                type="button"
                onClick={() => onChange(scripts.filter((s) => s.id !== script.id))}
                className="text-(--t-text-dim) hover:text-red-400 transition-colors shrink-0"
                aria-label={t("connections.loginScripts.remove")}
              >
                <Icon icon="lucide:x" width={14} />
              </button>
            </div>
          );
        })}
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
