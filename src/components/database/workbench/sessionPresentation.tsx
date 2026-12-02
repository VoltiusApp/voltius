// How an open session is shown wherever it is listed: the session strip on the
// database page and the app title bar. Both read the same label, tooltip,
// state marks and menu, so a session looks and behaves alike in either place.
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { StatusDot } from "@/components/shared/StatusDot";
import type { StatusTone } from "@/utils/statusTone";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { EnvironmentBadge, ReadOnlyLock } from "../connections/badges";

const STATUS_TONE: Record<WorkbenchSession["status"], StatusTone> = {
  connected: "connected",
  busy: "connecting",
  error: "error",
};

type SessionView = Pick<
  WorkbenchSession,
  "name" | "database" | "serverVersion" | "writable" | "environment" | "color" | "status" | "transaction"
>;

/** The database name, when it differs from the connection name and belongs next to it. */
export function sessionDatabaseLabel(session: Pick<WorkbenchSession, "name" | "database">): string | null {
  return session.database && session.database !== session.name ? session.database : null;
}

export function sessionTooltip(session: SessionView, t: TFunction): string {
  return [
    session.name,
    sessionDatabaseLabel(session),
    session.serverVersion,
    session.writable ? "" : t("database.workbench.status.readOnly"),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Environment, read-only lock, open transaction and connection state, left to right. */
export function SessionMarks({ session }: { session: SessionView }) {
  const { t } = useTranslation();
  return (
    <>
      <EnvironmentBadge environment={session.environment} color={session.color} compact />
      {!session.writable && <ReadOnlyLock size={12} />}
      {session.transaction.open && (
        <span
          title={t("database.workbench.status.transactionOpen", {
            count: session.transaction.statements,
          })}
          className="shrink-0 px-1 rounded-sm text-[10px] font-bold leading-4 text-(--t-status-warning) bg-[color-mix(in_srgb,var(--t-status-warning)_16%,transparent)]"
        >
          {t("database.workbench.session.transactionBadge")}
        </span>
      )}
      <StatusDot
        tone={STATUS_TONE[session.status]}
        size="sm"
        motion={session.status === "busy" ? "pulse" : undefined}
        label={t("database.workbench.session.status." + session.status)}
        className="mx-0.5"
      />
    </>
  );
}

export function sessionMenuItems(
  t: TFunction,
  sessions: readonly Pick<WorkbenchSession, "id">[],
  sessionId: string,
  close: (sessionId: string) => void,
): ContextMenuItem[] {
  return [
    {
      label: t("database.workbench.session.disconnect"),
      icon: "lucide:unplug",
      onClick: () => close(sessionId),
    },
    {
      label: t("database.workbench.session.closeOthers"),
      icon: "lucide:x",
      disabledReason:
        sessions.length < 2 ? t("database.workbench.session.noOtherSessions") : undefined,
      onClick: () => sessions.filter((s) => s.id !== sessionId).forEach((s) => close(s.id)),
    },
  ];
}
