import { Fragment, type MouseEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { Connection, DatabaseTlsMode } from "@/types";
import {
  activeDatabase, activeTransaction, activityOf, openTransactionCount, transactionLocks, useDatabaseStore,
  type DbActivity, type DbConnectionStatus, type DbSessionState,
} from "@/stores/databaseStore";
import { useStatusBarPresence } from "@/stores/statusBarStore";
import { useConnection } from "@/hooks/useAllConnections";
import { StatusDot } from "@/components/shared/StatusDot";
import { StatusStrip, StatusStripBadge } from "@/components/shared/StatusStrip";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import { STATUS_TONE_COLOR, sessionStatusTone } from "@/utils/statusTone";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { formatNumber } from "@/utils/localeFormat";
import { DATABASE_ENGINE } from "@/lib/database/engines";

const TLS_ICON: Record<DatabaseTlsMode, string> = {
  verify: "lucide:shield-check",
  no_verify: "lucide:shield-alert",
  disable: "lucide:shield-off",
};

const MODES = [
  { manual: false, key: "auto", icon: "lucide:zap" },
  { manual: true, key: "manual", icon: "lucide:hand" },
] as const;

const ENDINGS = [
  { commit: true, key: "commit", icon: "lucide:check", color: "var(--t-accent)" },
  { commit: false, key: "rollback", icon: "lucide:undo-2", color: "var(--t-status-error)" },
] as const;

const MENU_GAP = 8;

function Dim({ icon, spin, children }: { icon?: string; spin?: boolean; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1 tabular-nums text-(--t-text-dim)">
      {icon && <Icon icon={icon} width={11} className={spin ? "animate-spin" : undefined} />}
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

function StripButton({ icon, label, color = "var(--t-text-dim)", lockedReason, onClick, ...rest }: {
  icon: string; label: string; color?: string; lockedReason?: string; onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  title?: string; "aria-haspopup"?: "menu";
}) {
  return (
    <button
      type="button"
      {...rest}
      aria-disabled={lockedReason ? true : undefined}
      title={lockedReason ?? rest.title}
      onClick={lockedReason ? undefined : onClick}
      className="flex items-center gap-1 h-5 px-1.5 rounded whitespace-nowrap transition-colors hover:bg-(--t-bg-card-hover) focus-ring aria-disabled:opacity-40 aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
      style={{ color }}
    >
      <Icon icon={icon} width={11} />
      {label}
    </button>
  );
}

function activityLabel(t: TFunction, a: DbActivity) {
  return a.kind === "exporting"
    ? t("database.activity.exporting", { table: a.table, rows: formatNumber(a.rows) })
    : t(`database.activity.${a.kind}`);
}

function TransactionSlot({ sessionId, session, readOnly, connected }: {
  sessionId: string; session: DbSessionState; readOnly: boolean; connected: boolean;
}) {
  const { t } = useTranslation();
  const setManualCommit = useDatabaseStore((s) => s.setManualCommit);
  const endTransaction = useDatabaseStore((s) => s.endTransaction);
  const menu = useContextMenu();
  const locks = transactionLocks(session, { readOnly, connected });
  const open = activeTransaction(session);
  const others = openTransactionCount(session) - (open === null ? 0 : 1);
  const mode = MODES.find((m) => m.manual === session.manualCommit) ?? MODES[0];
  const reason = (key: string | null) => (key ? t(key) : undefined);
  const modeText = (m: (typeof MODES)[number]) => ({
    label: t(`database.transaction.mode.${m.key}`), hint: t(`database.transaction.mode.${m.key}Hint`),
  });
  const current = modeText(mode);

  return (
    <span className="flex items-center gap-1.5 min-w-0">
      <StripButton
        icon={mode.icon}
        label={current.label}
        title={current.hint}
        aria-haspopup="menu"
        lockedReason={reason(locks.mode)}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          menu.openAt({ left: r.left, bottom: r.top - MENU_GAP });
        }}
      />
      {open !== null && (
        <>
          <span role="status" className="whitespace-nowrap tabular-nums text-(--t-status-warning)">
            {t("database.transaction.open", { count: open })}
          </span>
          {ENDINGS.map((end) => (
            <StripButton
              key={end.key}
              icon={end.icon}
              label={t(`database.transaction.${end.key}`)}
              color={end.color}
              lockedReason={reason(locks.end)}
              onClick={() => void endTransaction(sessionId, end.commit)}
            />
          ))}
        </>
      )}
      {others > 0 && <Dim>{t("database.transaction.others", { count: others })}</Dim>}
      {menu.pos && (
        <ContextMenu
          pos={menu.pos}
          onClose={menu.close}
          direction="up"
          items={MODES.map((m) => ({
            ...modeText(m),
            icon: m.manual === session.manualCommit ? "lucide:check" : m.icon,
            onClick: () => setManualCommit(sessionId, m.manual),
          }))}
        />
      )}
    </span>
  );
}

export function DatabaseStatusStrip({ sessionId, session, connection, status, visible }: {
  sessionId: string; session: DbSessionState; connection: Connection; status: DbConnectionStatus; visible: boolean;
}) {
  const { t } = useTranslation();
  useStatusBarPresence(visible);
  const settings = connection.database;
  const hops = connection.jump_hosts ?? [];
  const lastHop = hops.length ? hops[hops.length - 1] : undefined;
  const hopConnection = useConnection(lastHop?.connection_id);
  const via = hopConnection ? connectionDisplayName(hopConnection) : lastHop?.host;
  const tone = sessionStatusTone(status);
  const tls = settings && settings.engine !== "sqlite" ? (settings.tls_mode ?? "verify") : null;
  const activity = activityOf(session);
  const database = activeDatabase(session) ?? session.databases?.default ?? null;

  return (
    <StatusStrip>
      <div className="flex items-center gap-2 h-full min-w-0">
        {settings && <StatusStripBadge>{DATABASE_ENGINE[settings.engine].short}</StatusStripBadge>}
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
          <Dotted
            items={[
              activity && <Dim key="activity" icon="lucide:loader-circle" spin>{activityLabel(t, activity)}</Dim>,
              <TransactionSlot
                key="transaction"
                sessionId={sessionId}
                session={session}
                readOnly={settings.read_only ?? false}
                connected={status === "connected"}
              />,
              DATABASE_ENGINE[settings.engine].label,
              settings.engine === "sqlite" ? settings.sqlite_path : (database ?? settings.database),
            ]}
          />
        </div>
      )}
    </StatusStrip>
  );
}
