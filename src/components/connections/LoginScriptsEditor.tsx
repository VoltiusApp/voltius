import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { Connection, LoginScript } from "@/types";
import { MAX_LOGIN_SCRIPT_FIELD_LENGTH, MAX_LOGIN_SCRIPTS, isValidLoginScriptExpect } from "@/services/loginScripts";
import { getGlobalLoginScripts, useGlobalLoginScripts } from "@/stores/connectivitySettingsStore";
import { usePolicyLock } from "@/stores/policyStore";
import { FormHint } from "@/components/shared/FormHint";
import { OverrideRow } from "./formShared";

const inputClass = "form-input flex-1 min-w-0 px-2.5 h-8 rounded-lg text-xs outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)";
const invalidInputClass = "border-(--t-status-error)";

export function LoginScriptsEditor({
  scripts,
  onChange,
  disabled,
}: {
  scripts: LoginScript[];
  onChange: (scripts: LoginScript[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const update = (id: string, patch: Partial<LoginScript>) =>
    onChange(scripts.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const remove = (id: string) => onChange(scripts.filter((s) => s.id !== id));
  const atLimit = scripts.length >= MAX_LOGIN_SCRIPTS;
  const add = () => onChange([...scripts, { id: crypto.randomUUID(), expect: "", send: "" }]);

  return (
    <div className="space-y-2">
      {scripts.length === 0 && (
        <p className="text-xs text-(--t-text-dim)">{t("connections.loginScripts.empty")}</p>
      )}
      {scripts.map((script, index) => {
        const invalid = !isValidLoginScriptExpect(script.expect);
        return (
          <div key={script.id} className="flex items-start gap-1.5">
            <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              <div className="min-w-0 space-y-1">
                <input
                  value={script.expect}
                  disabled={disabled}
                  aria-label={t("connections.loginScripts.expectLabel", { index: index + 1 })}
                  aria-invalid={invalid || undefined}
                  maxLength={MAX_LOGIN_SCRIPT_FIELD_LENGTH}
                  placeholder={t("connections.loginScripts.expectPlaceholder")}
                  onChange={(e) => update(script.id, { expect: e.target.value })}
                  className={`${inputClass}${invalid ? ` ${invalidInputClass}` : ""}`}
                />
                {invalid && (
                  <p className="text-3xs text-(--t-status-error)">{t("connections.loginScripts.invalidRegex")}</p>
                )}
              </div>
              <input
                value={script.send}
                disabled={disabled}
                aria-label={t("connections.loginScripts.sendLabel", { index: index + 1 })}
                maxLength={MAX_LOGIN_SCRIPT_FIELD_LENGTH}
                placeholder={t("connections.loginScripts.sendPlaceholder")}
                onChange={(e) => update(script.id, { send: e.target.value })}
                className={inputClass}
              />
            </div>
            <button
              type="button"
              disabled={disabled}
              title={t("connections.loginScripts.remove")}
              aria-label={t("connections.loginScripts.remove")}
              onClick={() => remove(script.id)}
              className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg bg-(--t-bg-input) border border-(--t-border) text-(--t-text-dim) hover:text-(--t-status-error) disabled:opacity-50"
            >
              <Icon icon="lucide:x" width={13} />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        disabled={disabled || atLimit}
        onClick={add}
        className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg text-xs font-medium bg-(--t-bg-input) border border-(--t-border) text-(--t-accent) hover:opacity-75 disabled:opacity-50"
      >
        <Icon icon="lucide:plus" width={13} />
        {t("connections.loginScripts.add")}
      </button>
    </div>
  );
}

export interface LoginScriptFieldState {
  mode: "inherit" | "custom";
  scripts: LoginScript[];
  valid: boolean;
  setMode: (mode: "inherit" | "custom") => void;
  setScripts: (scripts: LoginScript[]) => void;
}

/** Per-host login scripts: inherit the app default (undefined), or own a list ([] disables them). */
export function useLoginScriptField(initial: Connection | undefined): LoginScriptFieldState {
  const [mode, setModeState] = useState<"inherit" | "custom">(
    initial?.login_scripts === undefined ? "inherit" : "custom",
  );
  const [scripts, setScripts] = useState<LoginScript[]>(() =>
    (initial?.login_scripts ?? []).map((s) => ({ ...s, id: s.id || crypto.randomUUID() })),
  );
  const setMode = useCallback((next: "inherit" | "custom") => {
    // Starting a custom list from the global one is the common case (e.g. tweak a host).
    if (next === "custom" && mode === "inherit" && scripts.length === 0) {
      setScripts(getGlobalLoginScripts().map((s) => ({ ...s, id: crypto.randomUUID() })));
    }
    setModeState(next);
  }, [mode, scripts.length]);

  return {
    mode,
    scripts,
    valid: mode === "inherit" || scripts.every((s) => isValidLoginScriptExpect(s.expect)),
    setMode,
    setScripts,
  };
}

/** The connection form's login scripts row plus its editor when overridden. */
export function LoginScriptsField({
  field,
  markDirty,
}: {
  field: LoginScriptFieldState;
  markDirty: () => void;
}) {
  const { t } = useTranslation();
  const [globalScripts] = useGlobalLoginScripts();
  const lock = usePolicyLock("appSettings.loginScripts");
  const options = [
    { value: "inherit", label: t("connections.loginScripts.inherit", { count: globalScripts.length }) },
    { value: "custom", label: t("connections.loginScripts.custom") },
  ];
  return (
    <>
      <OverrideRow
        icon="lucide:scroll-text"
        label={t("connections.loginScripts.title")}
        locked={lock.locked}
        value={field.mode}
        options={options}
        onChange={(v) => {
          markDirty();
          field.setMode(v as "inherit" | "custom");
        }}
      />
      {field.mode === "custom" ? (
        <>
          <LoginScriptsEditor
            scripts={field.scripts}
            disabled={lock.locked}
            onChange={(scripts) => {
              markDirty();
              field.setScripts(scripts);
            }}
          />
          <FormHint>{t("connections.loginScripts.hint")}</FormHint>
        </>
      ) : (
        <FormHint>{t("connections.loginScripts.globalHint")}</FormHint>
      )}
    </>
  );
}
