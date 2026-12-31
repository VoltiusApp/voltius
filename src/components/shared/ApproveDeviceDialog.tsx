import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { INPUT_CLASS, Input } from "@/components/layout/authParts";
import { SettingsDialog } from "@/components/settings/sections/shared";
import { usePasswordPrompt } from "@/hooks/usePasswordPrompt";
import { isCurrentMasterPassword } from "@/services/account";
import { getAccountId } from "@/services/authTokens";
import { APPROVAL_DIGITS, answerApproval, refuseApproval, type AnsweredApproval, type ApprovalRequest } from "@/services/deviceApproval";
import { getSyncState } from "@/services/sync";
import { knownPlatformName } from "@/utils/platform";
import { readStoredPassword } from "@/services/recoveryKeyMemory";
import { useDeviceApprovalStore } from "@/stores/deviceApprovalStore";

const RECHECK_MS = 2_000;
const IDLE_RECHECK_MS = 30_000;
const FOCUS_RECHECK_MS = 10_000;

/** Mounted once in the main window: shows a request as soon as the stream, a reconnect or a refocus reveals one. */
export function ApproveDeviceHost() {
  const request = useDeviceApprovalStore((s) => s.request);
  const refresh = useDeviceApprovalStore((s) => s.refresh);
  // The request a dialog is open for: it stays until closed, even once the server has forgotten the request.
  const [shown, setShown] = useState<ApprovalRequest | null>(null);
  const closed = useRef(new Set<string>());

  useEffect(() => {
    let last = 0;
    const look = () => {
      // The open stream already tells.
      if (getSyncState().cloudActive) return;
      if (document.visibilityState !== "visible" || Date.now() - last < FOCUS_RECHECK_MS) return;
      last = Date.now();
      void refresh();
    };
    look();
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [refresh]);

  useEffect(() => {
    if (!shown && request?.state === "waiting" && !closed.current.has(request.id)) setShown(request);
  }, [shown, request]);

  if (!shown) return null;
  return (
    <ApproveDeviceDialog key={shown.id} request={shown} latest={request?.id === shown.id ? request : null} refresh={refresh}
      onClose={() => { closed.current.add(shown.id); setShown(null); }} />
  );
}

function ApproveDeviceDialog({ request, latest, refresh, onClose }: {
  request: ApprovalRequest;
  /** What the server says about it now; null once it is gone. */
  latest: ApprovalRequest | null;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const passwordPrompt = usePasswordPrompt();
  const [answered, setAnswered] = useState<AnsweredApproval | null>(null);
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const [asksPassword, setAsksPassword] = useState(false);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [over, setOver] = useState("");

  // The server relays the name the new device gave, and could write a confirmation number of its own in it.
  const platform = knownPlatformName(request.device_platform);
  const device = t("layout.approveDevice.unknownDevice") + (platform ? ` (${platform})` : "");
  const opened = !!latest?.opening;
  // Closing the window later must not refuse a request that is already settled.
  const settled = confirmation !== null || !!over;
  // Set once an approval was sent: its reply can get lost, and the new device then waits for this number.
  const sent = useRef<string | null>(null);

  useEffect(() => {
    // While busy, what the server reports may be this device's own doing.
    if (settled || busy) return;
    if (!latest) return sent.current ? setConfirmation(sent.current) : answered ? setOver(t("common.error.approvalExpired")) : onClose();
    if (!answered && latest.state !== "waiting") return setOver(t("layout.approveDevice.elsewhere"));
    const timer = setInterval(() => void refresh(), answered && (!opened || sent.current) ? RECHECK_MS : IDLE_RECHECK_MS);
    return () => clearInterval(timer);
  }, [latest, answered, busy, opened, settled, refresh, t, onClose]);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const refuse = () => {
    void refuseApproval(request.id).catch(() => {});
    onClose();
  };

  const proceed = () => attempt(async () => {
    const accountId = await getAccountId();
    if (!accountId) throw new Error(t("common.error.noAccountFound"));
    setAnswered(await answerApproval(request, accountId));
  });

  const approve = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      if (!answered || !latest) return;
      const numbers = await answered.numbers(latest);
      if (!numbers) return;
      if (typed.replace(/\D/g, "") !== numbers.digits) {
        await refuseApproval(request.id).catch(() => {});
        return setOver(t("common.error.approvalMismatch"));
      }
      const secret = asksPassword ? passwordPrompt.read(password) : await readStoredPassword();
      if (!secret) return setAsksPassword(true);
      if (asksPassword && !(await isCurrentMasterPassword(secret))) throw new Error(t("common.error.incorrectPassword"));
      sent.current = numbers.confirmation;
      await answered.approve(latest, secret);
      setConfirmation(numbers.confirmation);
    });
  };

  const text = (children: ReactNode) => <p className="text-sm leading-relaxed text-(--t-text-secondary)">{children}</p>;
  const actions = (label: string, onClick?: () => void, disabled = false) => (
    <div className="flex gap-2">
      <button type="button" onClick={refuse} className="btn btn-secondary flex-1 py-2 rounded-lg text-sm font-medium">
        {t("layout.approveDevice.refuse")}
      </button>
      <button type={onClick ? "button" : "submit"} onClick={onClick} disabled={busy || disabled}
        className="btn btn-primary flex-1 py-2 rounded-lg text-sm font-medium disabled:opacity-60">
        {label}
      </button>
    </div>
  );
  const done = (
    <button type="button" onClick={onClose} className="btn btn-primary w-full py-2 rounded-lg text-sm font-medium">
      {t("layout.approveDevice.done")}
    </button>
  );

  let body: ReactNode;
  if (confirmation) {
    body = (
      <>
        {text(t("layout.approveDevice.confirmBody"))}
        <p className="text-center text-4xl font-semibold tabular-nums tracking-widest text-(--t-text-primary) py-2 select-text">{confirmation}</p>
        {done}
      </>
    );
  } else if (over) {
    body = <>{text(over)}{done}</>;
  } else if (!answered) {
    body = <>{text(t("layout.approveDevice.askBody", { device }))}{error && <Problem>{error}</Problem>}{actions(t("layout.approveDevice.continue"), () => void proceed())}</>;
  } else {
    body = (
      <form onSubmit={approve} className="flex flex-col gap-4">
        {text(t("layout.approveDevice.typeBody"))}
        <Input type="text" placeholder={t("layout.approveDevice.digitsPlaceholder")} value={typed} onChange={setTyped} autoFocus
          className={`${INPUT_CLASS} font-mono tracking-wider`} />
        {asksPassword && <Input type="password" placeholder={passwordPrompt.placeholder} value={password} onChange={setPassword} autoFocus />}
        {error && <Problem>{error}</Problem>}
        {actions(t("layout.approveDevice.approve"), undefined, !opened || typed.replace(/\D/g, "").length !== APPROVAL_DIGITS || (asksPassword && !password))}
      </form>
    );
  }

  return (
    <SettingsDialog title={t("layout.approveDevice.title")} onClose={settled ? onClose : undefined}>
      <div className="flex flex-col gap-4">{body}</div>
    </SettingsDialog>
  );
}

function Problem({ children }: { children: ReactNode }) {
  return <p role="alert" className="text-xs text-(--t-status-error)">{children}</p>;
}
