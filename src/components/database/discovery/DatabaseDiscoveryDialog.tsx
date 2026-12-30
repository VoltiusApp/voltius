import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { Connection, DatabaseSettings } from "@/types";
import { Modal, ModalCard } from "@/components/shared/Modal";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { avatarIconName, ConnectionAvatar } from "@/components/shared/ConnectionAvatar";
import ConnectionOverlay, { getDatabaseSteps } from "@/components/terminal/connection-overlay";
import { connectionIconKey } from "@/utils/iconOptions";
import { knocksOnConnect } from "@/services/portKnock";
import { liveSession } from "@/services/tmuxOnConnect";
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
import { discoverDatabases, discoveryErrorMessage, importDiscovered } from "@/services/databaseDiscovery";
import { cancelConnect } from "@/services/authPrompt";
import { appToast } from "@/services/appToast";
import { GREYED_CLASS, reasonTitle } from "@/components/shared/greyed";
import { useCopyText } from "@/hooks/useCopyText";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { WorkspaceOverlay } from "@/components/shared/WindowPortal";
import { useIsMobile } from "@/utils/platform";
import { discoveryFooter, discoveryFootnote, discoveryRows, foundName, importable, type DiscoveryChoice, type DiscoveryPhase, type DiscoveryRow } from "./discovery";
import { hostAndPort } from "@/utils/connectionType";

const FOOTER_BUTTON = "px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-1.5";

type Frame = (parts: { body: ReactNode; footer: ReactNode }) => ReactNode;
type Phase = { kind: Exclude<DiscoveryPhase, "error"> } | { kind: "error"; message: string };

export function DatabaseDiscoveryDialog() {
  const { t } = useTranslation();
  const sourceId = useDatabaseDiscoveryStore((s) => s.sourceId);
  const source = useAllConnections().find((c) => c.id === sourceId);
  const isMobile = useIsMobile();
  if (!source) return null;
  const title = t("database.discover.title", { host: connectionDisplayName(source) });
  const frame: Frame = isMobile
    ? ({ body, footer }) => <BottomSheet title={title} onClose={closeDatabaseDiscovery} footer={<div className="px-4 pt-2 pb-3">{footer}</div>}>{body}</BottomSheet>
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
  return <WorkspaceOverlay key={source.id}><DiscoveryContent source={source} frame={frame} /></WorkspaceOverlay>;
}

function DiscoveryContent({ source, frame }: { source: Connection; frame: Frame }) {
  const { t } = useTranslation();
  const can = usePermissions();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<DiscoveryRow[]>([]);
  const [containerWarning, setContainerWarning] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const host = connectionDisplayName(source);

  const [run, setRun] = useState<{ id: string; sessionId?: string } | null>(null);
  const knocks = knocksOnConnect(source);
  const steps = useMemo(() => getDatabaseSteps(knocks), [knocks, t]);

  useEffect(() => {
    let live = true;
    const discoveryId = crypto.randomUUID();
    const sessionId = liveSession(source.id);
    setRun({ id: discoveryId, sessionId });
    setPhase({ kind: "loading" });
    discoverDatabases(source, discoveryId, sessionId).then(
      ({ found, containerError }) => {
        if (!live) return;
        setRows(discoveryRows(found, source.id, allConnections()));
        setContainerWarning(containerError ? discoveryErrorMessage(containerError) : null);
        setPhase({ kind: "ready" });
      },
      (err) => { if (live) setPhase({ kind: "error", message: discoveryErrorMessage(err) }); },
    ).finally(() => { live = false; });
    return () => {
      if (live) void cancelConnect(discoveryId);
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.id, attempt]);

  const update = (i: number, patch: Partial<DiscoveryChoice>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, choice: { ...r.choice, ...patch } } : r)));

  const chosen = rows.filter(importable).length;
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

  const body = phase.kind === "loading" && run && !run.sessionId ? (
    <ConnectionOverlay
      sessionId={run.id}
      status="connecting"
      name={host}
      subtitle={t("database.discover.searching", { host })}
      icon={avatarIconName(connectionIconKey(source), false)}
      vaultId={source.vault_id}
      connectionId={source.id}
      steps={steps}
      stepEventName={`ssh-step-${run.id}`}
      className="flex justify-center py-6"
    />
  ) : phase.kind === "loading" ? (
    <div className="flex items-center justify-center gap-2 py-12 text-sm text-(--t-text-dim)" data-discovery-state="loading">
      <Icon icon="lucide:loader-circle" width={16} className="animate-spin" />
      {t("database.discover.searching", { host })}
    </div>
  ) : phase.kind === "error" ? (
    <div className="py-6" data-discovery-state="error">
      <div className="flex items-start gap-2.5 px-4 py-3 rounded-lg text-sm" style={statusSurface("error")}>
        <Icon icon="lucide:circle-alert" width={16} className="shrink-0 mt-0.5" />
        <span className="flex-1 break-words">{phase.message}</span>
      </div>
    </div>
  ) : rows.length === 0 ? (
    <EmptyState size="section" icon="lucide:database" title={t("database.discover.emptyTitle")} body={t("database.discover.emptyBody")} />
  ) : (
    <div className="space-y-2 pb-2" data-discovery-state="ready">
      {containerWarning && (
        <div className="flex items-start gap-1.5 px-2 py-1.5 rounded-md text-xs" style={statusSurface("warning")} data-discovery-container-warning>
          <Icon icon="lucide:triangle-alert" width={14} className="shrink-0 mt-0.5" />
          <span className="flex-1 break-words">{t("database.discover.containersSkipped", { reason: containerWarning })}</span>
        </div>
      )}
      {rows.map((row, i) => (
        <DiscoveryRowCard key={row.found.id} row={row} via={host} onChange={(patch) => update(i, patch)} />
      ))}
    </div>
  );

  const footerKind = discoveryFooter(phase.kind, rows);
  const footer = (
    <div className="space-y-3" data-discovery-footer={footerKind}>
      {footerKind === "import" && <p className="text-xs text-(--t-text-dim)" data-discovery-footnote>{discoveryFootnote(rows, host, t)}</p>}
      <div className="flex gap-2 justify-end">
        <button type="button" onClick={closeDatabaseDiscovery} className={`btn btn-secondary ${FOOTER_BUTTON}`}>
          {t("common.action.cancel")}
        </button>
        {footerKind === "retry" && (
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className={`btn btn-primary ${FOOTER_BUTTON}`}>
            <Icon icon="lucide:rotate-cw" width={14} />
            {t("database.discover.retry")}
          </button>
        )}
        {footerKind === "import" && <button
          type="button"
          onClick={() => void runImport()}
          disabled={importing || chosen === 0 || !canCreate}
          {...reasonTitle(!canCreate && t("database.discover.noPermission"))}
          data-discovery-import
          className={`btn btn-primary ${FOOTER_BUTTON}`}
        >
          {importing && <Icon icon="lucide:loader-circle" width={14} className="animate-spin" />}
          {t("database.discover.import", { n: chosen })}
        </button>}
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
  const inVault = duplicate || !!saved;
  const blocked = inVault || !target;
  const blockedReason = saved ? t("database.discover.saved") : duplicate ? t("database.discover.duplicate") : target ? undefined : t("database.discover.noAddress");
  const title = choice.name || foundName(found);
  const engineLabel = DATABASE_ENGINE[found.engine].label;
  const publishPort = DATABASE_ENGINE[found.engine].port;
  const settings: DatabaseSettings = { engine: found.engine, environment: choice.environment, read_only: choice.read_only };
  const detail = (icon: string, text: ReactNode, textClass = "truncate") => (
    <span className="flex items-start gap-1.5 min-w-0">
      <Icon icon={icon} width={12} className="shrink-0 mt-0.5 text-(--t-text-dim)" />
      <span className={`min-w-0 ${textClass}`}>{text}</span>
    </span>
  );

  return (
    <div className="rounded-lg border border-(--t-border) bg-(--t-bg-card)" data-discovery-row={found.id}>
      <div className="flex items-start gap-3 p-3">
        <button
          type="button"
          role="checkbox"
          aria-checked={importable(row) || inVault}
          aria-label={choice.name}
          disabled={blocked}
          {...reasonTitle(blockedReason)}
          onClick={() => onChange({ selected: !choice.selected })}
          className={`mt-2 ${GREYED_CLASS}`}
        >
          <CheckboxBox checked={importable(row) || inVault} />
        </button>
        <ConnectionAvatar connection={{ connection_type: "database", database: { engine: found.engine } }} size={32} />
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
            <span className="text-sm font-medium text-(--t-text-primary) truncate">{title}</span>
            {!title.startsWith(engineLabel) && <span className="text-xs text-(--t-text-dim) shrink-0" data-discovery-engine>{engineLabel}</span>}
            <EnvironmentPill environment={choice.environment} />
            {choice.read_only && <Icon icon="lucide:lock" width={12} className="shrink-0 text-(--t-text-dim)" aria-label={t("database.form.readOnly")} />}
          </div>
          {found.kind === "native"
            ? <div className="text-xs text-(--t-text-dim) break-words" data-discovery-uncertain={found.uncertain || undefined}>{t(found.uncertain ? "database.discover.nativeUncertain" : "database.discover.native")}</div>
            : <div className="text-xs font-mono text-(--t-text-dim) truncate">{[title !== found.container && found.container, found.image].filter(Boolean).join(" · ")}</div>}
          <div className="grid gap-1 text-xs text-(--t-text-secondary)">
            {target
              ? detail("lucide:route", <><span className="font-mono">{hostAndPort(target.via === "container" ? { port: target.port } : target)}</span> · {t(`database.discover.via.${target.via}`, { host: via, network: target.network ?? "" })}</>, "line-clamp-3 sm:line-clamp-2 wrap-anywhere")
              : detail("lucide:circle-off", found.rootless
                ? <>{t("database.discover.rootless")}<CopyCommand command={`-p 127.0.0.1:${publishPort}:${publishPort}`} /></>
                : t("database.discover.noAddress"), "wrap-anywhere")}
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {detail("lucide:database", found.database ?? t("database.form.databaseNamePlaceholder"))}
              {detail("lucide:user", found.username ?? "—")}
              {found.password ? (
                <span className="flex items-center gap-1.5 min-w-0">
                  <Icon icon="lucide:key-round" width={12} className="shrink-0 text-(--t-status-connected)" />
                  <span className={reveal ? "font-mono truncate select-all" : "truncate"}>{reveal ? found.password : t("database.discover.passwordFound")}</span>
                  <span className="relative w-6 h-4 shrink-0"><RevealToggle show={reveal} onToggle={() => setReveal((v) => !v)} /></span>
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
          className={`p-1.5 rounded-md text-(--t-text-dim) hover:text-(--t-text-primary) ${GREYED_CLASS}`}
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
              placeholder={foundName(found)}
              {...formIdentifierProps}
            />
          </div>
          <DatabaseSafetySection settings={settings} onChange={onChange} />
        </div>
      )}
    </div>
  );
}

function CopyCommand({ command }: { command: string }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopyText();
  return (
    <span className="mt-1 flex w-fit max-w-full items-center gap-1 rounded-md border border-(--t-border) bg-(--t-bg-elevated) pl-1.5 font-mono text-(--t-text-primary)">
      <span className="min-w-0 select-all wrap-anywhere">{command}</span>
      <IconOnlyButton
        icon={copied ? "lucide:check" : "lucide:copy"}
        label={t(copied ? "terminal.shared.copied" : "common.action.copy")}
        size={12}
        onClick={() => copy(command)}
        className={`p-1 rounded-md transition-colors ${copied ? "text-(--t-accent)" : "text-(--t-text-dim) hover:text-(--t-text-primary)"}`}
      />
    </span>
  );
}
