import { Fragment, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { Connection, DatabaseTlsMode } from "@/types";
import type { DbConnectionStatus } from "@/stores/databaseStore";
import { useStatusBarPresence } from "@/stores/statusBarStore";
import { useConnection } from "@/hooks/useAllConnections";
import { StatusDot } from "@/components/shared/StatusDot";
import { StatusStrip, StatusStripBadge } from "@/components/shared/StatusStrip";
import { STATUS_TONE_COLOR, sessionStatusTone } from "@/utils/statusTone";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { DATABASE_ENGINE } from "@/lib/database/engines";

const TLS_ICON: Record<DatabaseTlsMode, string> = {
  verify: "lucide:shield-check",
  no_verify: "lucide:shield-alert",
  disable: "lucide:shield-off",
};

function Dim({ icon, children }: { icon?: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1 text-(--t-text-dim)">
      {icon && <Icon icon={icon} width={11} />}
      {children}
    </span>
  );
}

function Dotted({ items }: { items: ReactNode[] }) {
  return (
    <>
      {items.filter(Boolean).map((item, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="text-(--t-text-dim)">·</span>}
          {item}
        </Fragment>
      ))}
    </>
  );
}

/** `database` is the active tab's, by name; null falls back to the host's setting. */
export function DatabaseStatusStrip({ connection, database, status, running, visible }: {
  connection: Connection; database: string | null; status: DbConnectionStatus; running: boolean; visible: boolean;
}) {
  const { t } = useTranslation();
  useStatusBarPresence(visible);
  const settings = connection.database;
  const hops = connection.jump_hosts ?? [];
  const lastHop = hops.length ? hops[hops.length - 1] : undefined;
  const hopConnection = useConnection(lastHop?.connection_id);
  const via = hopConnection ? connectionDisplayName(hopConnection) : lastHop?.host;
  const tone = sessionStatusTone(status);
  const label = running && status === "connected" ? "running" : status;
  const tls = settings && settings.engine !== "sqlite" ? (settings.tls_mode ?? "verify") : null;

  return (
    <StatusStrip>
      <div className="flex items-center gap-2 h-full min-w-0">
        {settings && <StatusStripBadge>{DATABASE_ENGINE[settings.engine].short}</StatusStripBadge>}
        <span className="flex items-center gap-1">
          <StatusDot tone={tone} size="sm" />
          <span style={{ color: STATUS_TONE_COLOR[tone] }}>{t(`database.workspace.status.${label}`)}</span>
        </span>
        <Dotted
          items={[
            via && <Dim key="via">{t("database.workspace.status.via", { name: via })}</Dim>,
            tls && <Dim key="tls" icon={TLS_ICON[tls]}>{t(`database.workspace.status.tls.${tls}`)}</Dim>,
            settings?.read_only && <Dim key="ro" icon="lucide:lock">{t("database.form.readOnly")}</Dim>,
          ]}
        />
      </div>
      {settings && (
        <div className="flex items-center gap-2 h-full min-w-0 text-(--t-text-dim)">
          <Dotted items={[DATABASE_ENGINE[settings.engine].label, settings.engine === "sqlite" ? settings.sqlite_path : (database ?? settings.database)]} />
        </div>
      )}
    </StatusStrip>
  );
}
