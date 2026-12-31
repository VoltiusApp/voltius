import { useCallback, useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke } from "@/lib/invoke";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { useTeamStore } from "@/stores/teamStore";
import { appFetch } from "@/services/http";
import { seatCost } from "@/services/seatMath";

const SEAT_PRICE_MONTHLY = 15;

interface Props {
  teamId: string;
  pendingUser: { user_id: string; handle: string } | null;
  pendingRole: string;
  pendingRoleIds?: string[];
  pendingName?: string;
  onClose: () => void;
  onSuccess: () => void;
}

export default function BuySeatsModal({ teamId, pendingUser, pendingRole, pendingRoleIds, pendingName, onClose, onSuccess }: Props) {
  const { t } = useTranslation();
  const { usedSeats, totalSeats } = useSubscriptionStore();
  const addMemberById = useTeamStore((s) => s.addMemberById);
  const [additionalSeats, setAdditionalSeats] = useState(1);
  // Kept while buying, because reloading the subscription clears the store first.
  const [buyingFrom, setBuyingFrom] = useState<number | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  // Set once the seats wait for a payment: buying again would replace that invoice with another one.
  const [invoice, setInvoice] = useState<{ url: string; target: number } | null>(null);
  // The seats are there. From now on the button only finishes the invite, also after a failed attempt.
  const [bought, setBought] = useState(false);

  const loading = buyingFrom != null;
  const currentTotal = buyingFrom ?? totalSeats;
  const cost = currentTotal == null ? null : seatCost(currentTotal, additionalSeats, SEAT_PRICE_MONTHLY);

  const buyDisabled = loading || (!invoice && !bought && (checking || !cost));

  const checkSeats = useCallback(async () => {
    setChecking(true);
    try {
      await useSubscriptionStore.getState().load();
    } finally {
      setChecking(false);
    }
  }, []);

  // Always, even with a known count: the request sends a total, so an outdated one would buy the wrong number.
  useEffect(() => { void checkSeats(); }, [checkSeats]);

  // Paying happens in the browser, so look again when the user comes back.
  useEffect(() => {
    if (!invoice || bought) return;
    const look = () => { if (document.visibilityState === "visible") void checkSeats(); };
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [invoice, bought, checkSeats]);

  useEffect(() => {
    if (invoice && totalSeats != null && totalSeats >= invoice.target) setBought(true);
  }, [invoice, totalSeats]);

  const openInvoice = (url: string) => {
    setError("");
    void openUrl(url).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };

  const finish = async () => {
    if (pendingUser) {
      await addMemberById(teamId, pendingUser.user_id, pendingRole, pendingName, pendingRoleIds);
    }
    onSuccess();
  };

  const handleContinue = async () => {
    setBuyingFrom(currentTotal);
    setError("");
    try {
      await finish();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBuyingFrom(null);
    }
  };

  const handleConfirm = async () => {
    if (!cost) return;
    setBuyingFrom(currentTotal);
    setError("");
    try {
      const serverUrl = await invoke<string | null>("keychain_get", { key: "server_url" });
      const jwt = await invoke<string | null>("keychain_get", { key: "jwt" });
      if (!serverUrl || !jwt) throw new Error(t("settings.account.buySeats.errorNotConnected"));

      const res = await appFetch(`${serverUrl}/v1/billing/seats`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
        body: JSON.stringify({ seats: cost.newTotal, invoice_immediately: true }),
      });
      if (!res.ok) {
        if (res.status === 422) {
          const failure = await res.json().catch(() => null) as { error?: string; used?: number } | null;
          if (failure?.error === "SEATS_BELOW_MEMBERS") {
            throw new Error(t("settings.account.buySeats.errorSeatsBelowMembers", { used: failure.used ?? usedSeats ?? 0 }));
          }
        }
        if (res.status === 402) {
          const failure = await res.json().catch(() => null) as { error?: string; invoice_url?: string } | null;
          if (failure?.error === "PAYMENT_REQUIRED" && failure.invoice_url?.startsWith("https://")) {
            setInvoice({ url: failure.invoice_url, target: cost.newTotal });
            openInvoice(failure.invoice_url);
            return;
          }
        }
        if (res.status === 404) throw new Error(t("settings.account.buySeats.errorNoSubscription"));
        throw new Error(t("settings.account.buySeats.errorUpdateSeats", { status: res.status }));
      }

      setBought(true);
      // Reload subscription to get updated seat counts
      await useSubscriptionStore.getState().load();

      await finish();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBuyingFrom(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: "rgba(0,0,0,0.6)" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="w-full max-w-sm mx-4 rounded-2xl p-6 space-y-5"
        style={{ background: "var(--t-bg-card)", border: "1px solid var(--t-border)" }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold" style={{ color: "var(--t-text-primary)" }}>
              {t("settings.account.buySeats.title")}
            </h2>
            <p className="text-xs mt-0.5" style={{ color: "var(--t-text-dim)" }}>
              {cost && t("settings.account.buySeats.seatsUsed", { used: usedSeats, total: currentTotal })}
              {pendingUser && <>{cost && " · "}{t("settings.account.buySeats.inviting")} <span className="font-medium">{pendingUser.handle}</span></>}
            </p>
          </div>
          <button onClick={onClose} className="shrink-0 mt-0.5" style={{ color: "var(--t-text-dim)" }}>
            <Icon icon="lucide:x" width={16} />
          </button>
        </div>

        {!invoice && !bought && (<>
        <div>
          <label className="block text-xs font-bold uppercase section-label tracking-widest mb-2" style={{ color: "var(--t-text-dim)" }}>
            {t("settings.account.buySeats.additionalSeats")}
          </label>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setAdditionalSeats((n) => Math.max(1, n - 1))}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-sm font-bold transition-colors"
              style={{ background: "var(--t-bg-elevated)", border: "1px solid var(--t-border)", color: "var(--t-text-primary)" }}
            >
              −
            </button>
            <span className="w-8 text-center text-sm font-semibold tabular-nums" style={{ color: "var(--t-text-primary)" }}>
              {additionalSeats}
            </span>
            <button
              onClick={() => setAdditionalSeats((n) => n + 1)}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-sm font-bold transition-colors"
              style={{ background: "var(--t-bg-elevated)", border: "1px solid var(--t-border)", color: "var(--t-text-primary)" }}
            >
              +
            </button>
            {cost && (
              <span className="text-xs ml-1" style={{ color: "var(--t-text-dim)" }}>
                {t("settings.account.buySeats.seatsTotal", { from: currentTotal, to: cost.newTotal })}
              </span>
            )}
          </div>
        </div>

        {cost ? (
          <div className="rounded-xl px-4 py-3 space-y-1" style={{ background: "var(--t-bg-elevated)", border: "1px solid var(--t-border)" }}>
            <div className="flex items-center justify-between text-xs">
              <span style={{ color: "var(--t-text-secondary)" }}>
                {t("settings.account.buySeats.priceRow", { count: cost.newTotal, price: SEAT_PRICE_MONTHLY })}
              </span>
              <span className="font-semibold tabular-nums" style={{ color: "var(--t-text-primary)" }}>
                {t("settings.account.buySeats.totalPerMonth", { amount: cost.monthlyCost })}
              </span>
            </div>
            <p className="text-2xs" style={{ color: "var(--t-text-dim)" }}>
              {t("settings.account.buySeats.proratedNote")}
            </p>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 min-h-14 rounded-xl px-4 py-3 text-xs" style={{ background: "var(--t-bg-elevated)", border: "1px solid var(--t-border)", color: "var(--t-text-secondary)" }}>
            {checking ? (
              <Icon icon="lucide:loader-circle" width={16} className="animate-spin mx-auto" />
            ) : (
              <>
                <span>{t("members.invite.seatsUnknown")}</span>
                <button onClick={() => void checkSeats()} className="btn btn-secondary shrink-0 px-2.5 py-1 rounded-lg text-xs">
                  {t("settings.account.sessions.retry")}
                </button>
              </>
            )}
          </div>
        )}
        </>)}

        {error && (
          <p className="text-xs px-1" style={{ color: "var(--t-status-error)" }}>{error}</p>
        )}

        <p role="status" className="text-xs px-1 empty:hidden" style={{ color: "var(--t-text-secondary)" }}>
          {bought ? t("settings.account.buySeats.paymentDone") : invoice && t("settings.account.buySeats.paymentOpen")}
        </p>

        <div className="flex gap-2">
          <button
            onClick={onClose}
            className="btn btn-secondary flex-1 px-3 py-2 rounded-lg text-sm"
          >
            {t("settings.shared.cancel")}
          </button>
          <button
            onClick={() => {
              if (bought) void handleContinue();
              else if (invoice) openInvoice(invoice.url);
              else void handleConfirm();
            }}
            disabled={buyDisabled}
            className="btn btn-primary flex-1 px-3 py-2 rounded-lg text-sm font-medium"
            style={{ opacity: buyDisabled ? 0.6 : 1 }}
          >
            {loading
              ? <span className="flex items-center justify-center gap-1.5">
                  <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />
                  {t("settings.account.buySeats.processing")}
                </span>
              : bought
                ? t("settings.account.buySeats.continue")
                : invoice
                  ? t("settings.account.buySeats.openInvoice")
                  : t("settings.account.buySeats.buyAndInvite", { count: additionalSeats })
            }
          </button>
        </div>
      </div>
    </div>
  );
}
