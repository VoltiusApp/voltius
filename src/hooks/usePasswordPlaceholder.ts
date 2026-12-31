import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getAccountId } from "@/services/authTokens";
import { recoveryKeyState } from "@/services/recoveryKeyMemory";

/** What this device's account calls its password: someone who signed up with Google never chose a master password. */
export function usePasswordPlaceholder(): string {
  const { t } = useTranslation();
  const [usesKey, setUsesKey] = useState(false);
  useEffect(() => {
    let alive = true;
    void getAccountId().then((id) => { if (alive) setUsesKey(!!recoveryKeyState(id)); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  return t(usesKey ? "layout.recoveryKey.placeholder" : "layout.auth.masterPasswordPlaceholder");
}
