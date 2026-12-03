import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { Connection, DatabaseSettings } from "@/types";
import { Modal, ModalCard } from "@/components/shared/Modal";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { ConnectionAvatar } from "@/components/shared/ConnectionAvatar";
import { CheckboxBox } from "@/components/shared/Checkbox";
import { EmptyState } from "@/components/shared/EmptyState";
import { EnvironmentPill } from "@/components/shared/HostPill";
import { IconOnlyButton } from "@/components/database/shared/IconOnlyButton";
import { RevealToggle } from "@/components/shared/vaultObjectForm";
import { formIdentifierProps, formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { statusSurface } from "@/components/shared/statusSurface";
import { DatabaseSafetySection } from "@/components/connections/DatabaseFields";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { allConnections } from "@/stores/connectionStore";
import { useAllConnections } from "@/hooks/useAllConnections";
import { usePermissions } from "@/hooks/usePermission";
import { closeDatabaseDiscovery, useDatabaseDiscoveryStore } from "@/stores/databaseDiscoveryStore";
import { cancelDiscovery, discoverDatabases, discoveryErrorMessage, importDiscovered } from "@/services/databaseDiscovery";
import { appToast } from "@/services/appToast";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { useIsMobile } from "@/utils/platform";
import { discoveryRows, importable, type DiscoveryChoice, type DiscoveryRow } from "./discovery";

type Frame = (parts: { body: ReactNode; footer: ReactNode }) => ReactNode;
type Phase = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready" };

export function DatabaseDiscoveryDialog() {
  const { t } = useTranslation();
  const sourceId = useDatabaseDiscoveryStore((s) => s.sourceId);
  const source = useAllConnections().find((c) => c.id === sourceId);
  const isMobile = useIsMobile();
  if (!source) return null;
  const title = t("database.discover.title", { host: connectionDisplayName(source) });
  const frame: Frame = isMobile
    ? ({ body, footer }) => <BottomSheet title={title} onClose={closeDatabaseDiscovery} footer={footer}>{body}</BottomSheet>
    : ({ body, footer }) => (
      <Modal onClose={closeDatabaseDiscovery}>
        <ModalCard solid className="flex flex-col w-[min(42rem,calc(100vw-2rem))] max-h-[min(40rem,85vh)]">
          <div className="flex items-center gap-3 px-5 pt-5 pb-3">
            <Icon icon="lucide:database-search" width={18} className="text-(--t-accent)" />
            <h2 className="text-sm font-semibold text-(--t-text-bright) truncate">{title}</h2>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-5">{body}</div>
          <div className="px-5 py-4">{footer}</div>
        </ModalCard>
      </Modal>
    );
  return <DiscoveryContent key={source.id} source={source} frame={frame} />;
}

function DiscoveryContent({ source, frame }: { source: Connection; frame: Frame }) {
  const { t } = useTranslation();
  const can = usePermissions();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<DiscoveryRow[]>([]);
  const [importing, setImporting] = useState(false);
  const host = connectionDisplayName(source);

  useEffect(() => {
    let live = true;
    const discoveryId = crypto.randomUUID();
    setPhase({ kind: "loading" });
    discoverDatabases(source, discoveryId).then(
      (found) => {
        if (!live) return;
        setRows(discoveryRows(found, source.id, allConnections()));
        setPhase({ kind: "ready" });
      },
      (err) => { if (live) setPhase({ kind: "error", message: discoveryErrorMessage(err) }); },
    ).finally(() => { live = false; });
    return () => {
      if (live) void cancelDiscovery(discoveryId);
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.id, attempt]);

  const update = (i: number, patch: Partial<DiscoveryChoice>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, choice: { ...r.choice, ...patch } } : r)));

  const chosen = rows.filter(importable).length;
  const duplicates = rows.filter((r) => r.duplicate).length;
  const canCreate = can("EDIT_CONNECTIONS", source.vault_id);

  const runImport = async () => {
    setImporting(true);
    const before = rows.filter((r) => r.saved).length;
    const result = await importDiscovered(rows, source, setRows);
    setImporting(false);
    const saved = result.filter((r) => r.saved).length - before;
    const failed = result.filter((r) => r.error && !r.saved).length;
    if (saved > 0) appToast("success", t("database.discover.imported", { n: saved }));
    if (failed > 0) {
      appToast("error", t("database.discover.importFailed", { n: failed }));
      return;
    }
    const { onImported } = useDatabaseDiscoveryStore.getState();
    closeDatabaseDiscovery();
    onImported?.();
  };

  const body = phase.kind === "loading" ? (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-(--t-text-dim)" data-discovery-state="loading">
      <Icon icon="lucide:loader-circle" width={16} className="animate-spin" />
      {t("database.discover.searching", { host })}
    </div>
  ) : phase.kind === "error" ? (
    <div className="py-6 space-y-3" data-discovery-state="error">
      <div className="flex items-start gap-2.5 px-4 py-3 rounded-lg text-sm" style={statusSurface("error")}>
        <Icon icon="lucide:circle-alert" width={16} className="shrink-0 mt-0.5" />
        <span className="flex-1 break-words">{phase.message}</span>
      </div>
      <button type="button" onClick={() => setAttempt((n) => n + 1)} className="btn btn-secondary px-3 py-1.5 rounded-lg text-sm flex items-center gap-1.5">
        <Icon icon="lucide:rotate-cw" width={14} />
        {t("database.discover.retry")}
      </button>
    </div>
  ) : rows.length === 0 ? (
    <EmptyState size="section" icon="lucide:database" title={t("database.discover.emptyTitle")} body={t("database.discover.emptyBody")}
      action={{ label: t("database.discover.retry"), icon: "lucide:rotate-cw", onClick: () => setAttempt((n) => n + 1) }} />
  ) : (
    <div className="space-y-2 pb-2" data-discovery-state="ready">
      {rows.map((row, i) => (
        <DiscoveryRowCard key={row.found.containerId} row={row} via={host} onChange={(patch) => update(i, patch)} />
      ))}
    </div>
  );

  const footer = (
    <div className="space-y-3">
      <p className="text-xs text-(--t-text-dim)">
        {t("database.discover.footnote", { host })}
        {duplicates > 0 && <> {t("database.discover.duplicatesSkipped", { n: duplicates })}</>}
      </p>
      <div className="flex gap-2 justify-end">
        <button type="button" onClick={closeDatabaseDiscovery} className="btn btn-secondary px-4 py-2 rounded-lg text-sm font-medium">
          {t("common.action.cancel")}
        </button>
        <button
          type="button"
          onClick={() => void runImport()}
          disabled={importing || chosen === 0 || !canCreate}
          title={canCreate ? undefined : t("database.discover.noPermission")}
          data-discovery-import
          className="btn btn-primary px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-1.5"
        >
          {importing && <Icon icon="lucide:loader-circle" width={14} className="animate-spin" />}
          {t("database.discover.import", { n: chosen })}
        </button>
      </div>
    </div>
  );

  return frame({ body, footer });
}

function DiscoveryRowCard({ row, via, onChange }: { row: DiscoveryRow; via: string; onChange: (patch: Partial<DiscoveryChoice>) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [reveal, setReveal] = useState(false);
  const { found, choice, duplicate, saved, error } = row;
  const target = found.target;
  const blocked = duplicate || !target || !!saved;
  const settings: DatabaseSettings = { engine: found.engine, environment: choice.environment, read_only: choice.read_only };
  const detail = (icon: string, text: ReactNode) => (
    <span className="flex items-center gap-1.5 min-w-0">
      <Icon icon={icon} width={12} className="shrink-0 text-(--t-text-dim)" />
      <span className="truncate">{text}</span>
    </span>
  );

  return (
    <div className="rounded-lg border border-(--t-border) bg-(--t-bg-card)" data-discovery-row={found.container}>
      <div className="flex items-start gap-3 p-3">
        <button
          type="button"
          role="checkbox"
          aria-checked={importable(row)}
          aria-label={choice.name}
          disabled={blocked}
          onClick={() => onChange({ selected: !choice.selected })}
          className="mt-2 disabled:opacity-40"
        >
          <CheckboxBox checked={importable(row)} />
        </button>
        <ConnectionAvatar connection={{ connection_type: "database", database: { engine: found.engine } }} size={32} />
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-medium text-(--t-text-primary) truncate">{choice.name || found.container}</span>
            <span className="text-xs text-(--t-text-dim) shrink-0">{DATABASE_ENGINE[found.engine].label}</span>
            <EnvironmentPill environment={choice.environment} />
            {choice.read_only && <Icon icon="lucide:lock" width={12} className="shrink-0 text-(--t-text-dim)" aria-label={t("database.form.readOnly")} />}
          </div>
          <div className="text-xs font-mono text-(--t-text-dim) truncate">{found.container} · {found.image}</div>
          <div className="grid gap-1 text-xs text-(--t-text-secondary)">
            {target
              ? detail("lucide:route", <><span className="font-mono">{target.via === "container" ? found.container : target.host}:{target.port}</span> · {t(`database.discover.via.${target.via}`, { host: via, network: target.network ?? "" })}</>)
              : detail("lucide:circle-off", t(found.rootless ? "database.discover.rootless" : "database.discover.noAddress"))}
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {detail("lucide:database", found.database ?? t("database.form.databaseNamePlaceholder"))}
              {detail("lucide:user", found.username ?? "—")}
              {found.password ? (
                <span className="flex items-center gap-1.5 min-w-0">
                  <Icon icon="lucide:key-round" width={12} className="shrink-0 text-(--t-status-connected)" />
                  <span className={reveal ? "font-mono truncate select-all" : "truncate"}>{reveal ? found.password : t("database.discover.passwordFound")}</span>
                  <span className="relative w-5 h-4 shrink-0"><RevealToggle show={reveal} onToggle={() => setReveal((v) => !v)} /></span>
                </span>
              ) : detail("lucide:key-round", found.passwordFile ? t("database.discover.passwordFile", { path: found.passwordFile }) : t("database.discover.noPassword"))}
            </div>
            {saved
              ? detail("lucide:circle-check", t("database.discover.saved"))
              : duplicate && detail("lucide:copy-check", t("database.discover.duplicate"))}
          </div>
          {error && !saved && (
            <div className="flex items-start gap-1.5 mt-1 px-2 py-1.5 rounded-md text-xs" style={statusSurface("error")} data-discovery-row-error>
              <Icon icon="lucide:circle-alert" width={12} className="shrink-0 mt-0.5" />
              <span className="break-words">{t("database.discover.rowFailed", { error })}</span>
            </div>
          )}
        </div>
        <IconOnlyButton
          icon={open ? "lucide:chevron-up" : "lucide:chevron-down"}
          label={t("common.action.edit")}
          size={16}
          onClick={() => setOpen((v) => !v)}
          disabled={blocked}
          aria-expanded={open}
          className="p-1.5 rounded-md text-(--t-text-dim) hover:text-(--t-text-primary) disabled:opacity-40"
        />
      </div>
      {open && !blocked && (
        <div className="px-3 pb-3 space-y-3">
          <div>
            <label className={formLabelClass} style={formLabelStyle}>{t("database.discover.name")}</label>
            <input
              className={formInputClass}
              style={formInputStyle}
              value={choice.name}
              onChange={(e) => onChange({ name: e.target.value })}
              placeholder={found.container}
              {...formIdentifierProps}
            />
          </div>
          <DatabaseSafetySection settings={settings} onChange={onChange} />
        </div>
      )}
    </div>
  );
}
