import i18n from "@/i18n";
import { appToast } from "@/services/appToast";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import { isMobileShell } from "@/utils/platform";
import { isRunnableSession } from "@/utils/sessionType";

export function openPasswordPicker(sessionId: string): void {
  const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
  if (!session || !isRunnableSession(session)) return void appToast("info", i18n.t("terminal.passwordPicker.notConnected"));
  if (isMobileShell()) useMobileNavStore.getState().openSheet({ kind: "passwords", sessionId });
  else useUIStore.getState().setPasswordPickerFor(sessionId);
}
