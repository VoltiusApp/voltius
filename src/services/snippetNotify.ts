import { useNotificationStore } from "@/stores/notificationStore";
import type { ToastSeverity } from "@/plugins/api";
import i18n from "@/i18n";

/** Toast attributed to Snippets, named in the current app language. */
export function notifySnippets(
  message: string,
  severity: ToastSeverity,
  duration = 8000,
  action?: { label: string; onClick: () => void },
): void {
  useNotificationStore.getState().addToast({
    source: { kind: "plugin", id: "snippets", name: i18n.t("layout.nav.snippets"), icon: "lucide:braces" },
    type: "toast",
    message,
    severity,
    duration,
    action,
  });
}
