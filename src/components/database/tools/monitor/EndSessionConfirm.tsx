import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import type { DbEndMode, DbEndOutcome, DbServerSession } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { appToast } from "@/services/appToast";
import { isProduction } from "@/lib/database/engines";
import { toError } from "@/stores/databaseStore";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { hostLabels } from "../../shared/useProductionConfirm";
import { WarnLine } from "../shared/ToolFrame";
import { END_ICON, QueryBlock, SessionSummary, workspaceDatabase } from "./MonitorSessions";
import { M } from "./monitorParts";

export interface EndRequest { row: DbServerSession; mode: DbEndMode }

export function EndSessionConfirm({ request: { row, mode }, connection, queryHidden, end, onClose }: {
  request: EndRequest;
  connection: Connection;
  queryHidden: boolean;
  end: () => Promise<DbEndOutcome | null>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { name, environment } = hostLabels(t, connection);
  const production = isProduction(connection);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await end();
      if (outcome === "notSupported") {
        setError(t(`${M}.outcome.notSupported`));
        setBusy(false);
        return;
      }
      if (outcome === "alreadyEnded") appToast("info", t(`${M}.outcome.alreadyEnded`));
      else if (outcome === "done") appToast("success", t(`${M}.outcome.${mode}`));
      onClose();
    } catch (e) {
      setError(describeError(toError(e), t));
      setBusy(false);
    }
  };

  return (
    <ConfirmModal
      tone={production || mode === "terminate" ? "danger" : "warning"}
      icon={production ? "lucide:shield-alert" : END_ICON[mode]}
      title={t(`${M}.confirm.${mode}Title`)}
      subtitle={t(`${M}.confirm.host`, { name: environment ? `${name} (${environment})` : name })}
      message={t(`${M}.confirm.${mode}Message`)}
      confirmLabel={t(`${M}.action.${mode}`)}
      busy={busy}
      busyLabel={t(`${M}.confirm.busy`)}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      <div data-monitor-confirm={mode} data-production={production || undefined} className="flex flex-col gap-2 min-w-0">
        <SessionSummary row={row} />
        <QueryBlock row={row} hidden={queryHidden} />
        {row.own === "workspace" && <WarnLine data-monitor-confirm-workspace="">{t(`${M}.confirm.workspace.${mode}`, { database: workspaceDatabase(t, row) })}</WarnLine>}
        {error && <p role="alert" className="text-xs wrap-break-word text-(--t-status-error)">{error}</p>}
      </div>
    </ConfirmModal>
  );
}
