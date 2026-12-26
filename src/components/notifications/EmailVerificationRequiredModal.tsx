import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DialogButton, HeroDialog } from "@/components/shared/AdaptiveDialog";
import { resendVerificationEmail } from "@/services/account";
import { EMAIL_VERIFICATION_REQUIRED_EVENT } from "@/services/billingCheckout";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";

export function EmailVerificationRequiredModal() {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const [sending, setSending] = useState(false);
  const addToast = useNotificationStore((s) => s.addToast);

  useEffect(() => {
    const handler = () => setVisible(true);
    window.addEventListener(EMAIL_VERIFICATION_REQUIRED_EVENT, handler);
    return () => window.removeEventListener(EMAIL_VERIFICATION_REQUIRED_EVENT, handler);
  }, []);

  if (!visible) return null;

  async function handleResend() {
    setSending(true);
    try {
      await resendVerificationEmail();
      addToast({
        source: APP_SOURCE,
        type: "toast",
        message: t("notifications.emailVerification.toast.sent"),
        severity: "success",
        duration: 3500,
      });
    } catch (e) {
      addToast({
        source: APP_SOURCE,
        type: "toast",
        message: e instanceof Error ? e.message : t("notifications.emailVerification.toast.sendFailed"),
        severity: "error",
        duration: 5000,
      });
    } finally {
      setSending(false);
    }
  }

  const close = () => setVisible(false);

  return (
    <HeroDialog
      onClose={close}
      title={t("notifications.emailVerification.modal.title")}
      body={t("notifications.emailVerification.modal.body")}
      className="flex flex-col gap-4 animate-fadeIn p-8"
      style={{ width: "min(28rem, 92vw)" }}
    >
      <div className="flex flex-col gap-2">
        <DialogButton tone="primary" onClick={() => void handleResend()} disabled={sending}>
          {sending ? t("notifications.emailVerification.modal.resending") : t("notifications.emailVerification.modal.resend")}
        </DialogButton>
        <DialogButton tone="ghost" onClick={close}>{t("common.action.close")}</DialogButton>
      </div>
    </HeroDialog>
  );
}
