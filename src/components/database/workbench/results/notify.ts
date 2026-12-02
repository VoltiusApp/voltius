// App toasts for workbench actions (export, copy, save).
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";

export function notify(message: string, severity: "info" | "success" | "error" = "success"): void {
  useNotificationStore.getState().addToast({
    source: APP_SOURCE,
    type: "toast",
    message,
    severity,
    duration: severity === "error" ? 6000 : 3000,
  });
}
