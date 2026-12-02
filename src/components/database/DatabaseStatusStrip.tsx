import { Fragment, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { Connection, DatabaseTlsMode } from "@/types";
import type { DbSessionStatus } from "@/stores/databaseStore";
import { useConnection } from "@/hooks/useAllConnections";
import { StatusDot } from "@/components/shared/StatusDot";
import { StatusStrip } from "@/components/shared/StatusStrip";
import { STATUS_TONE_COLOR, type StatusTone } from "@/utils/statusTone";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { DATABASE_ENGINE_LABELS, DATABASE_ENGINE_SHORT_LABELS } from "@/utils/connectionType";

const STATUS_TONE: Record<DbSessionStatus, StatusTone> = {
  connecting: "connecting",
  ready: "connected",
  running: "connected",
  error: "error",
  closed: "idle",
};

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

export function DatabaseStatusStrip({ connection, status }: { connection: Connection; status: DbSessionStatus }) {
  const { t } = useTranslation();
  const settings = connection.database;
  const hops = connection.jump_hosts ?? [];
  const lastHop = hops.length ? hops[hops.length - 1] : undefined;
  const hopConnection = useConnection(lastHop?.connection_id);
  const via = hopConnection ? connectionDisplayName(hopConnection) : lastHop?.host;
  const tone = STATUS_TONE[status];
  const tls = settings && settings.engine !== "sqlite" ? (settings.tls_mode ?? "verify") : null;

  return (
    <StatusStrip>
      <div className="flex items-center gap-2 h-full min-w-0">
        {settings && <span className="px-1.5 text-[10px] font-semibold text-(--t-text-dim)">{DATABASE_ENGINE_SHORT_LABELS[settings.engine]}</span>}
        <span className="flex items-center gap-1">
          <StatusDot tone={tone} size="sm" />
          <span style={{ color: STATUS_TONE_COLOR[tone] }}>{t(`database.workspace.status.${status}`)}</span>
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
          <Dotted items={[DATABASE_ENGINE_LABELS[settings.engine], settings.engine === "sqlite" ? settings.sqlite_path : settings.database]} />
        </div>
      )}
    </StatusStrip>
  );
}
