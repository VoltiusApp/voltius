import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getAccountId } from "@/services/authTokens";
import { parseRecoveryKey } from "@/services/recoveryKey";
import { recoveryKeyState } from "@/services/recoveryKeyMemory";

/** Asking for this device's account password: someone who signed up with Google has a recovery key instead. */
export function usePasswordPrompt(label = "layout.auth.masterPasswordPlaceholder"): { placeholder: string; read: (typed: string) => string } {
  const { t } = useTranslation();
  const [usesKey, setUsesKey] = useState(false);
  useEffect(() => {
    let alive = true;
    void getAccountId().then((id) => { if (alive) setUsesKey(!!recoveryKeyState(id)); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  return {
    placeholder: t(usesKey ? "layout.recoveryKey.placeholder" : label),
    // Keys are derived from the exact text, so one typed without its dashes is put back in shape.
    read: (typed) => (usesKey && parseRecoveryKey(typed)) || typed,
  };
}
