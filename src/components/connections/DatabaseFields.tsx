import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { DatabaseContainer, DatabaseEngine, DatabaseEnvironment, DatabaseSettings, DatabaseTlsMode } from "@/types";
import { DATABASE_ENGINE, DATABASE_ENGINES } from "@/lib/database/engines";
import { FormSelect } from "@/components/shared/FormSelect";
import { FormSection, formIdentifierProps, formInputClass, formInputStyle } from "@/components/shared/Panel";
import { Pills } from "@/components/shared/Pills";
import { ChipInput } from "@/components/shared/ChipInput";
import { Toggle } from "@/components/shared/Toggle";
import { ChoiceChip } from "@/components/vault-share/ChoiceChip";
import { SlideOverHeader } from "@/components/shared/slideOver";
import { LockedField } from "@/components/sshConfig/ManagedHost";
import { FieldError, type useRequiredField } from "@/components/shared/fieldValidation";
import { openSystemDialog, pickWithFileInput } from "@/services/systemDialog";
import { certificateCommonName, isPemCertificate } from "@/lib/database/certificate";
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

export function SqlitePathField({ path, onChange, field }: {
  path: string;
  onChange: (path: string) => void;
  field: ReturnType<typeof useRequiredField>;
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
          onChange={(e) => onChange(e.target.value)}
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

export function DatabaseTlsSection({ settings, onChange, onOpenCa }: {
  settings: DatabaseSettings;
  onChange: Patch;
  onOpenCa: () => void;
}) {
  const { t } = useTranslation();
  const mode = settings.tls_mode ?? "verify";
  const ca = settings.ca_pem;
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
        value={ca ? (certificateCommonName(ca) ?? t("database.form.caSet")) : t("database.form.caNone")}
        onClick={onOpenCa}
        disabledReason={mode === "verify" ? undefined : t("database.form.caNeedsVerify")}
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

export function DatabaseCaPanel({ value, onChange, onBack }: {
  value: string | undefined;
  onChange: (pem: string | undefined) => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const edit = (text: string) => {
    const valid = !text.trim() || isPemCertificate(text);
    setDraft(valid ? null : text);
    if (valid) onChange(text || undefined);
  };
  return (
    <div className="flex flex-col h-full overflow-hidden bg-(--t-bg-card)">
      <SlideOverHeader icon="lucide:file-badge" title={t("database.form.caCertificate")} onBack={onBack} />
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
        <FormHint>{t("database.form.caHint")}</FormHint>
        <div>
          <textarea
            className={`${formInputClass} font-mono text-xs h-48 resize-none`}
            style={formInputStyle}
            value={draft ?? value ?? ""}
            onChange={(e) => edit(e.target.value)}
            placeholder={"-----BEGIN CERTIFICATE-----\n..."}
            aria-label={t("database.form.caCertificate")}
            aria-invalid={draft !== null || undefined}
            {...formIdentifierProps}
          />
          <FieldError show={draft !== null}>{t("database.form.caInvalid")}</FieldError>
        </div>
        <button type="button" onClick={() => fileRef.current && pickWithFileInput(fileRef.current)} className="btn btn-secondary px-3 py-1.5 rounded-lg text-sm flex items-center gap-1.5">
          <Icon icon="lucide:file-up" width={14} />
          {t("database.form.caImport")}
        </button>
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          accept=".pem,.crt,.cer"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void file.text().then(edit, notifyError);
          }}
        />
      </div>
    </div>
  );
}
