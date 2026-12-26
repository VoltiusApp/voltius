import { WorkspaceOverlay } from "@/components/shared/WindowPortal";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { useDeepLinkStore } from "@/stores/deepLinkStore";
import { intentKey } from "@/services/deepLinkUrl";
import { parseEnrollmentToken } from "@/services/enrollment/enrollmentToken";
import { useUIStore } from "@/stores/uiStore";
import { CONFIRM_SPECS, type ConfirmRoute, type ConfirmSpec, type SheetIntent } from "./deepLinkConfirmSpecs";
import type { TranslatableMessage } from "@/plugins/installErrors";
import { translateWith } from "@/i18n/translate";

export function DeepLinkConfirmModal() {
  const prompt = useDeepLinkStore((s) => s.prompt);
  if (!prompt) return null;
  return (
    <WorkspaceOverlay key={intentKey(prompt)}>
      {prompt.route === "enroll" ? <EnrollLink token={prompt.token} /> : <ConfirmSheet intent={prompt} />}
    </WorkspaceOverlay>
  );
}

function EnrollLink({ token }: { token: string }) {
  const openEnroll = useUIStore((s) => s.openEnroll);
  useEffect(() => {
    const parts = parseEnrollmentToken(token);
    if (parts) openEnroll(parts, "link");
    useDeepLinkStore.getState().dismissPrompt();
  }, [token, openEnroll]);
  return null;
}

function failureMessage(spec: ConfirmSpec<ConfirmRoute, unknown>, e: unknown): TranslatableMessage {
  return spec.errorMessage?.(e, spec.errorKey) ?? { key: spec.errorKey };
}

function ConfirmSheet({ intent }: { intent: SheetIntent }) {
  const { t } = useTranslation();
  const dismissPrompt = useDeepLinkStore((s) => s.dismissPrompt);
  // The spec is picked by the intent's own route, so the pairing is right by
  // construction — TypeScript cannot prove that through the index. Same shape as
  // `ROUTES[intent.route] as RouteCodec<Route>` in deepLinkUrl.ts.
  const spec = CONFIRM_SPECS[intent.route] as ConfirmSpec<ConfirmRoute, unknown>;

  const [loaded, setLoaded] = useState<unknown>(null);
  const [loading, setLoading] = useState(!!spec.load);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslatableMessage | null>(null);

  // `t` is deliberately absent from the deps: it is a new function on every
  // locale change, and re-running `load` would fetch a second time without
  // resetting the state below, leaving accept live over a stale result.
  useEffect(() => {
    if (!spec.load) return;
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    setError(null);
    void spec
      .load(intent)
      .then((value) => {
        if (!cancelled) setLoaded(value);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setLoadFailed(true);
        setError(failureMessage(spec, e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [intent, spec]);

  const details = spec.details(intent, loaded, t);
  // A sheet that could not name what it is about must never be acceptable. A
  // failed *accept* is different: it leaves the button live so the user can retry.
  const acceptable = !loading && !loadFailed && (spec.canAccept?.(loaded) ?? true);

  const handleAccept = async () => {
    if (busy || !acceptable) return;
    setBusy(true);
    setError(null);
    try {
      await spec.accept(intent, loaded, t);
      dismissPrompt();
    } catch (e) {
      setError(failureMessage(spec, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmModal
      title={details.title}
      message={details.body}
      tone="primary"
      icon={spec.icon}
      confirmLabel={t(spec.acceptLabelKey)}
      onConfirm={() => void handleAccept()}
      onCancel={dismissPrompt}
      busy={busy}
      disabled={!acceptable}
      confirmOnEnter={false}
    >
      {loading && <p className="text-xs text-(--t-text-dim)">{t("common.state.loading")}</p>}
      {spec.extra?.(loaded, t)}
      {details.note && <p className="text-xs text-(--t-text-dim)">{details.note}</p>}
      {error && <p className="text-xs text-(--t-status-error)">{translateWith(t, error.key, error.params)}</p>}
    </ConfirmModal>
  );
}
