import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import type { DbPrincipalChange } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { appToast } from "@/services/appToast";
import { isProduction } from "@/lib/database/engines";
import { toError } from "@/stores/databaseStore";
import type { ChangeOutcome } from "@/stores/databaseUsersStore";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import { hostLine } from "../../shared/useProductionConfirm";
import { CODE_BLOCK } from "../shared/ToolFrame";
import { U, changeKey, changeName, destructive } from "./usersParts";

export interface ChangeRunner {
  statements: (change: DbPrincipalChange) => Promise<string[]>;
  apply: (change: DbPrincipalChange) => Promise<ChangeOutcome>;
}

export function ChangeConfirm({ change, connection, runner, mobile, onCancel, onDone }: {
  change: DbPrincipalChange;
  mobile: boolean;
  connection: Connection;
  runner: ChangeRunner;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [statements, setStatements] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const production = isProduction(connection);
  const danger = destructive(change);
  const key = changeKey(change);
  const who = changeName(change);
  useBackInterceptor(mobile, onCancel);

  useEffect(() => {
    let live = true;
    runner.statements(change).then(
      (list) => { if (live) setStatements(list); },
      (e: unknown) => { if (live) setError(describeError(toError(e), t)); },
    );
    return () => { live = false; };
  }, [runner, change, t]);

  const confirm = async () => {
    if (!statements || busy) return;
    setBusy(true);
    setError(null);
    try {
      const kept = (await runner.apply(change)) === "kept";
      appToast(kept ? "warning" : "success", t(`${U}.done.${kept ? "kept" : key}`, { name: who }));
      onDone();
    } catch (e) {
      setError(describeError(toError(e), t));
      setBusy(false);
    }
  };

  return (
    <ConfirmModal
      tone={danger ? "danger" : production ? "warning" : "primary"}
      icon={production ? "lucide:shield-alert" : undefined}
      title={t(`${U}.confirm.${key}`, { name: who })}
      subtitle={hostLine(t, connection)}
      message={t(`${U}.confirm.${change.kind === "drop" ? "dropMessage" : "message"}`)}
      confirmLabel={t(`${U}.confirm.run`)}
      busy={busy || !statements}
      busyLabel={busy ? t(`${U}.confirm.busy`) : statements || error ? undefined : t(`${U}.confirm.preparing`)}
      onConfirm={() => void confirm()}
      onCancel={onCancel}
    >
      <div data-users-confirm={key} data-production={production || undefined} data-danger={danger || undefined} className="flex flex-col gap-2 min-w-0">
        {statements && (
          <pre data-users-statements="" className={`${CODE_BLOCK} mx-0! max-h-48 overflow-y-auto whitespace-pre-wrap wrap-break-word`}>
            {statements.map((s) => `${s};`).join("\n")}
          </pre>
        )}
        {error && <p role="alert" className="text-xs wrap-break-word text-(--t-status-error)">{error}</p>}
      </div>
    </ConfirmModal>
  );
}
