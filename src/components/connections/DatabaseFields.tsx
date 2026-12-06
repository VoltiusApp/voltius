import { isUnixSocketPath, unixSocketPathProblem } from "@/utils/tunnelFormat";
import { type ClipboardEvent, type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { DatabaseContainer, DatabaseEngine, DatabaseEnvironment, DatabaseSettings, DatabaseTlsMode } from "@/types";
import { DATABASE_ENGINE, DATABASE_ENGINES } from "@/lib/database/engines";
import { FormSelect } from "@/components/shared/FormSelect";
import { FormSection, formIdentifierProps, formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { Pills } from "@/components/shared/Pills";
import { ChipInput } from "@/components/shared/ChipInput";
import { Toggle } from "@/components/shared/Toggle";
import { ChoiceChip } from "@/components/vault-share/ChoiceChip";
import { SlideOverHeader } from "@/components/shared/slideOver";
import { LockedField } from "@/components/sshConfig/ManagedHost";
import { FieldError, type useRequiredField } from "@/components/shared/fieldValidation";
import { openSystemDialog, pickWithFileInput } from "@/services/systemDialog";
import { certificateCommonName, isPemCertificate, isPemPrivateKey } from "@/lib/database/certificate";
import { parseConnectionUrl, type ParsedConnection, type UrlProblem } from "@/lib/database/connectionUrl";
import { useIsMobile } from "@/utils/platform";
import { notifyError } from "@/utils/notifyError";
import { DrillInRow, FormHint, SettingRow } from "./formShared";

type Patch = (patch: Partial<DatabaseSettings>) => void;

const TLS_MODES: DatabaseTlsMode[] = ["verify", "no_verify", "disable"];
const ENVIRONMENTS: (DatabaseEnvironment | undefined)[] = [undefined, "development", "staging", "production"];

export function DatabaseEngineField({ engine, onChange }: { engine: DatabaseEngine; onChange: (engine: DatabaseEngine) => void }) {
  const { t } = useTranslation();
  return (
    <LockedField label={t("database.form.engine")} locked={false}>
      <FormSelect
        value={engine}
        title={t("database.form.engine")}
        options={DATABASE_ENGINES.map((e) => ({ value: e, label: DATABASE_ENGINE[e].label }))}
        onChange={(v) => onChange(v as DatabaseEngine)}
      />
    </LockedField>
  );
}

export type ConnectionUrlPaste = ReturnType<typeof useConnectionUrlPaste>;

export function useConnectionUrlPaste(apply: (connection: ParsedConnection) => void) {
  const [problem, setProblem] = useState<UrlProblem | null>(null);
  const take = (text: string) => {
    const parsed = parseConnectionUrl(text);
    setProblem(typeof parsed === "string" ? parsed : null);
    if (parsed && typeof parsed === "object") apply(parsed);
    return parsed !== null;
  };
  return {
    problem,
    onPaste: (e: ClipboardEvent<HTMLInputElement>) => {
      if (take(e.clipboardData.getData("text"))) e.preventDefault();
    },
    // Mobile keyboards insert clipboard text without a paste event.
    tookChange: (previous: string, next: string) => {
      if (next.length - previous.length > 1) return take(next);
      setProblem(null);
      return false;
    },
  };
}

export function ConnectionUrlError({ url }: { url: ConnectionUrlPaste }) {
  const { t } = useTranslation();
  return (
    <FieldError show={url.problem !== null}>
      {url.problem === "namedInstance" ? t("database.form.urlNamedInstance") : t("database.form.urlInvalid")}
    </FieldError>
  );
}

export function SqlitePathField({ path, onChange, field, url }: {
  path: string;
  onChange: (path: string) => void;
  field: ReturnType<typeof useRequiredField>;
  url: ConnectionUrlPaste;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const browse = () => void openSystemDialog({ multiple: false, directory: false })
    .then((picked) => { if (typeof picked === "string") onChange(picked); })
    .catch(notifyError);
  return (
    <LockedField label={<>{t("database.form.sqlitePath")} <span className="text-(--t-accent)">*</span></>} locked={false}>
      <div className="flex gap-2">
        <input
          className={`${formInputClass} font-mono`}
          style={formInputStyle}
          value={path}
          onChange={(e) => { if (!url.tookChange(path, e.target.value)) onChange(e.target.value); }}
          onPaste={url.onPaste}
          placeholder={t("database.form.sqlitePathPlaceholder")}
          {...formIdentifierProps}
          {...field.fieldProps}
        />
        {!isMobile && (
          <button type="button" onClick={browse} className="btn btn-secondary shrink-0 px-3 rounded-lg text-sm flex items-center gap-1.5">
            <Icon icon="lucide:folder-open" width={14} />
            {t("database.form.browse")}
          </button>
        )}
      </div>
      <FieldError show={field.invalid} />
      <ConnectionUrlError url={url} />
    </LockedField>
  );
}

export function DatabaseNameField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <LockedField label={t("database.form.databaseName")} locked={false}>
      <input
        className={formInputClass}
        style={formInputStyle}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("database.form.databaseNamePlaceholder")}
        {...formIdentifierProps}
      />
    </LockedField>
  );
}

export function DatabaseShownField({ settings, onChange }: { settings: DatabaseSettings; onChange: Patch }) {
  const { t } = useTranslation();
  const [input, setInput] = useState("");
  const names = settings.shown_databases ?? [];
  const add = (name: string) => {
    if (!names.includes(name)) onChange({ shown_databases: [...names, name] });
    setInput("");
  };
  return (
    <LockedField label={t("database.form.shownDatabases")} locked={false}>
      <div className="flex flex-col gap-2">
        <Pills
          labelled
          value={settings.show_all_databases ? "all" : "only"}
          onChange={(v) => onChange({ show_all_databases: v === "all" })}
          options={[
            { value: "all", label: t("database.form.shownAll") },
            { value: "only", label: t("database.form.shownOnly") },
          ]}
        />
        {!settings.show_all_databases && (
          <ChipInput
            value={names}
            input={input}
            onInputChange={setInput}
            onAdd={add}
            addOnBlur
            onRemove={(n) => onChange({ shown_databases: names.filter((x) => x !== n) })}
            renderChip={(n, children) => (
              <span key={n} className="flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium font-mono bg-(--t-bg-elevated) text-(--t-text-primary)">
                {children}
              </span>
            )}
            removeLabel={(n) => t("database.form.shownRemove", { name: n })}
            placeholder={t("database.form.shownPlaceholder")}
            ariaLabel={t("database.form.shownDatabases")}
          />
        )}
        <FormHint>{t("database.form.shownHint")}</FormHint>
      </div>
    </LockedField>
  );
}

/** Where each engine's server listens locally on a stock Debian or Ubuntu install. */
export const SOCKET_DEFAULT_PATH: Partial<Record<DatabaseEngine, string>> = {
  mysql: "/run/mysqld/mysqld.sock",
  mariadb: "/run/mysqld/mysqld.sock",
  postgres: "/var/run/postgresql/.s.PGSQL.5432",
};

function socketExample(engine: DatabaseEngine): string {
  return engine === "postgres" ? "/var/run/postgresql" : (SOCKET_DEFAULT_PATH.mysql ?? "");
}

export function socketCapable(engine: DatabaseEngine): boolean {
  return engine in SOCKET_DEFAULT_PATH;
}

/** The socket path after an engine change: a default path follows the engine, a path the user typed stays. */
export function nextSocketHost(host: string, from: DatabaseEngine, to: DatabaseEngine): string {
  const next = SOCKET_DEFAULT_PATH[to];
  if (!next) return "";
  return host === SOCKET_DEFAULT_PATH[from] ? next : host;
}

export function DatabaseRouteField({ socket, onChange }: { socket: boolean; onChange: (socket: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <LockedField label={t("database.form.route")} locked={false}>
      <Pills
        labelled
        value={socket ? "socket" : "tcp"}
        onChange={(v) => onChange(v === "socket")}
        options={[
          { value: "tcp", label: t("database.form.routeTcp") },
          { value: "socket", label: t("database.form.routeSocket") },
        ]}
      />
    </LockedField>
  );
}

/** A socket path must be absolute and fit `sockaddr_un`. */
export function socketPathValid(path: string): boolean {
  return isUnixSocketPath(path) && !unixSocketPathProblem(path);
}

export function DatabaseSocketField({ engine, path, onChange, hasJumpHost, autoFocus }: { engine: DatabaseEngine; path: string; onChange: (path: string) => void; hasJumpHost: boolean; autoFocus?: boolean }) {
  const { t } = useTranslation();
  return (
    <div>
      <LockedField label={<>{t("database.form.socketPath")} <span className="text-(--t-accent)">*</span></>} locked={false}>
        <input
          className={formInputClass}
          style={formInputStyle}
          value={path}
          onChange={(e) => onChange(e.target.value)}
          autoFocus={autoFocus}
          data-database-socket
          {...formIdentifierProps}
        />
      </LockedField>
      {path !== "" && !socketPathValid(path) && <p className="mt-1 text-xs text-(--t-status-error)" data-database-socket-invalid>{t("database.form.socketPathInvalid", { example: socketExample(engine) })}</p>}
      <FormHint>{t(engine === "postgres" ? "database.form.socketHintPostgres" : "database.form.socketHint")}</FormHint>
      {!hasJumpHost && <p className="mt-1 text-xs text-(--t-status-warning)" data-database-socket-no-jump>{t("database.form.socketNeedsJumpHost")}</p>}
    </div>
  );
}

const RUNTIME_LABEL: Record<DatabaseContainer["runtime"], string> = { docker: "Docker", podman: "Podman" };

export function DatabaseContainerField({ container }: { container: DatabaseContainer }) {
  const { t } = useTranslation();
  return (
    <div>
      <div className="flex gap-2.5">
        <LockedField className="flex-1 min-w-0" label={t("database.discover.containerTarget")} locked>
          <input
            className={`${formInputClass} text-ellipsis`}
            style={formInputStyle}
            value={container.name}
            title={container.name}
            readOnly
            data-database-container
            {...formIdentifierProps}
          />
        </LockedField>
        <LockedField className="w-20" label={t("connections.common.port")} locked>
          <input className={formInputClass} style={formInputStyle} value={container.port} readOnly />
        </LockedField>
      </div>
      <FormHint>{t("database.discover.containerTargetHint", { runtime: RUNTIME_LABEL[container.runtime] })}</FormHint>
    </div>
  );
}

export function DatabaseTlsSection({ settings, onChange, onOpenCa, onOpenClientCert }: {
  settings: DatabaseSettings;
  onChange: Patch;
  onOpenCa: () => void;
  onOpenClientCert: () => void;
}) {
  const { t } = useTranslation();
  const mode = settings.tls_mode ?? "verify";
  const engine = DATABASE_ENGINE[settings.engine];
  const summary = (pem: string | undefined) => (pem ? (certificateCommonName(pem) ?? t("database.form.caSet")) : t("database.form.caNone"));
  const clientUnavailable = !engine.clientCertificates ? t("database.form.clientCertUnsupported", { engine: engine.label })
    : mode === "disable" ? t("database.form.clientCertNeedsTls")
    : undefined;
  return (
    <FormSection label={t("database.form.sectionTls")}>
      <LockedField label={t("database.form.tlsMode")} locked={false}>
        <FormSelect
          value={mode}
          title={t("database.form.tlsMode")}
          options={TLS_MODES.map((m) => ({ value: m, label: t(`database.form.tls.${m}`) }))}
          onChange={(v) => onChange({ tls_mode: v as DatabaseTlsMode })}
        />
      </LockedField>
      <DrillInRow
        icon="lucide:file-badge"
        label={t("database.form.caCertificate")}
        count={0}
        value={summary(settings.ca_pem)}
        onClick={onOpenCa}
        disabledReason={mode === "verify" ? undefined : t("database.form.caNeedsVerify")}
      />
      <DrillInRow
        icon="lucide:id-card"
        label={t("database.form.clientCertificate")}
        count={0}
        value={summary(settings.client_cert_pem)}
        onClick={onOpenClientCert}
        disabledReason={clientUnavailable}
      />
    </FormSection>
  );
}

export function DatabaseSafetySection({ settings, onChange }: { settings: DatabaseSettings; onChange: Patch }) {
  const { t } = useTranslation();
  return (
    <FormSection label={t("database.form.sectionSafety")}>
      <LockedField label={t("database.form.environmentLabel")} locked={false}>
        <div className="flex flex-wrap gap-1.5">
          {ENVIRONMENTS.map((env) => (
            <ChoiceChip
              key={env ?? "none"}
              label={t(`database.form.environment.${env ?? "none"}`)}
              selected={settings.environment === env}
              onClick={() => onChange({ environment: env })}
            />
          ))}
        </div>
      </LockedField>
      <SettingRow icon="lucide:lock" label={t("database.form.readOnly")} hint={t("database.form.readOnlyHint")}>
        <Toggle checked={!!settings.read_only} onChange={(v) => onChange({ read_only: v })} />
      </SettingRow>
    </FormSection>
  );
}

export function DrillInPanel({ icon, title, hint, onBack, children }: {
  icon: string;
  title: string;
  hint: string;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col h-full overflow-hidden bg-(--t-bg-card)">
      <SlideOverHeader icon={icon} title={title} onBack={onBack} />
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
        <FormHint>{hint}</FormHint>
        {children}
      </div>
    </div>
  );
}

interface PemFieldProps {
  label: string;
  showLabel?: boolean;
  value: string | undefined;
  onChange: (pem: string | undefined) => void;
}

function PemField({ label, showLabel, value, onChange, isValid, invalidMessage, placeholder, accept }: PemFieldProps & {
  isValid: (text: string) => boolean;
  invalidMessage: string;
  placeholder: string;
  accept: string;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const edit = (text: string) => {
    const valid = !text.trim() || isValid(text);
    setDraft(valid ? null : text);
    if (valid) onChange(text || undefined);
  };
  return (
    <div className="space-y-2">
      <div>
        {showLabel && <label className={formLabelClass} style={formLabelStyle}>{label}</label>}
        <textarea
          className={`${formInputClass} font-mono text-xs h-48 resize-none`}
          style={formInputStyle}
          value={draft ?? value ?? ""}
          onChange={(e) => edit(e.target.value)}
          placeholder={placeholder}
          aria-label={label}
          aria-invalid={draft !== null || undefined}
          {...formIdentifierProps}
        />
        <FieldError show={draft !== null}>{invalidMessage}</FieldError>
      </div>
      <button type="button" onClick={() => fileRef.current && pickWithFileInput(fileRef.current)} className="btn btn-secondary px-3 py-1.5 rounded-lg text-sm flex items-center gap-1.5">
        <Icon icon="lucide:file-up" width={14} />
        {t("database.form.caImport")}
      </button>
      <input
        ref={fileRef}
        type="file"
        className="hidden"
        accept={accept}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void file.text().then(edit, notifyError);
        }}
      />
    </div>
  );
}

function CertificateField(props: PemFieldProps) {
  const { t } = useTranslation();
  return (
    <PemField
      {...props}
      isValid={isPemCertificate}
      invalidMessage={t("database.form.caInvalid")}
      placeholder={"-----BEGIN CERTIFICATE-----\n..."}
      accept=".pem,.crt,.cer"
    />
  );
}

export function DatabaseCaPanel({ value, onChange, onBack }: {
  value: string | undefined;
  onChange: (pem: string | undefined) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DrillInPanel icon="lucide:file-badge" title={t("database.form.caCertificate")} hint={t("database.form.caHint")} onBack={onBack}>
      <CertificateField label={t("database.form.caCertificate")} value={value} onChange={onChange} />
    </DrillInPanel>
  );
}

/** `privateKey` undefined: the vault hides this host's secrets from the viewer. */
export function DatabaseClientCertPanel({ cert, onCertChange, privateKey, onKeyChange, onBack }: {
  cert: string | undefined;
  onCertChange: (pem: string | undefined) => void;
  privateKey: string | undefined;
  onKeyChange: (pem: string | undefined) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  return (
    <DrillInPanel icon="lucide:id-card" title={t("database.form.clientCertificate")} hint={t("database.form.clientHint")} onBack={onBack}>
      <CertificateField label={t("database.form.clientCertField")} showLabel value={cert} onChange={onCertChange} />
      {privateKey !== undefined && (
        <PemField
          label={t("database.form.clientKey")}
          showLabel
          value={privateKey}
          onChange={onKeyChange}
          isValid={isPemPrivateKey}
          invalidMessage={t("database.form.clientKeyInvalid")}
          placeholder={"-----BEGIN PRIVATE KEY-----\n..."}
          accept=".pem,.key"
        />
      )}
    </DrillInPanel>
  );
}
