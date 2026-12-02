import { useMemo, useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { sql } from "@codemirror/lang-sql";
import { CodeField } from "@/components/shared/CodeField";
import { formIdentifierProps } from "@/components/shared/Panel";
import { MAX_CONNECT_TIMEOUT } from "./draft";
import { FieldBlock, FieldRow, Hint, TextField } from "./fields";
import { PemField } from "./PemField";
import type { SectionProps } from "./types";

/** A FormSection-styled block whose body folds away. */
export function CollapsibleSection({
  label,
  summary,
  open,
  onToggle,
  children,
}: {
  label: string;
  summary?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div data-form-section className="rounded-[var(--r-md)] overflow-hidden bg-(--t-bg-card)" style={{ boxShadow: "var(--t-ring)" }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="w-full flex items-center gap-2 px-4 py-2 text-left text-xs font-bold uppercase tracking-widest text-(--t-text-dim) hover:text-(--t-text-secondary)"
      >
        <Icon icon={open ? "lucide:chevron-down" : "lucide:chevron-right"} width={12} />
        <span className="flex-1">{label}</span>
        {!open && summary && <span className="normal-case tracking-normal font-normal truncate max-w-[55%]">{summary}</span>}
      </button>
      {open && <div className="px-4 py-3 space-y-3 border-t border-t-(--t-bg-card-hover)">{children}</div>}
    </div>
  );
}

function useSummary({ draft }: SectionProps): string {
  const { t } = useTranslation();
  const p = draft.profile;
  const parts = [
    p.connectTimeout && t("database.connections.advanced.summaryTimeout", { seconds: p.connectTimeout }),
    p.applicationName,
    p.initSql?.trim() && t("database.connections.advanced.summaryInit"),
    p.engine === "postgresql" && p.defaultSchema,
    (p.clientCertPem || draft.clientKey.mode !== "forget") && t("database.connections.advanced.summaryCert"),
  ];
  return parts.filter(Boolean).join(" · ");
}

export function AdvancedSection(props: SectionProps) {
  const { draft, update, updateProfile, onError } = props;
  const { t } = useTranslation();
  const summary = useSummary(props);
  const [open, setOpen] = useState(false);
  const extensions = useMemo(() => [sql()], []);
  const p = draft.profile;
  const certsBlocked = p.engine === "sqlserver";
  return (
    <CollapsibleSection
      label={t("database.connections.form.sections.advanced")}
      summary={summary}
      open={open}
      onToggle={() => setOpen((v) => !v)}
    >
      <FieldRow wide="7rem 1fr">
        <TextField
          label={t("database.connections.advanced.timeout")}
          type="number"
          min={1}
          max={MAX_CONNECT_TIMEOUT}
          placeholder="10"
          value={p.connectTimeout ?? ""}
          onChange={(e) => updateProfile({ connectTimeout: e.target.value ? Number(e.target.value) : undefined })}
        />
        <TextField
          label={t("database.connections.advanced.applicationName")}
          maxLength={128}
          placeholder="Voltius"
          value={p.applicationName ?? ""}
          onChange={(e) => updateProfile({ applicationName: e.target.value || undefined })}
        />
      </FieldRow>
      {p.engine === "postgresql" && (
        <TextField
          label={t("database.connections.advanced.defaultSchema")}
          maxLength={128}
          placeholder="public"
          value={p.defaultSchema ?? ""}
          {...formIdentifierProps}
          onChange={(e) => updateProfile({ defaultSchema: e.target.value || undefined })}
        />
      )}
      <FieldBlock label={t("database.connections.advanced.initSql")} hint={t("database.connections.advanced.initSqlHint")}>
        <CodeField
          value={p.initSql ?? ""}
          onChange={(initSql) => updateProfile({ initSql: initSql || undefined })}
          extensions={extensions}
          minHeight="3.5rem"
          placeholder="SET statement_timeout = '30s';"
          aria-label={t("database.connections.advanced.initSql")}
        />
      </FieldBlock>
      <PemField
        label={t("database.connections.advanced.clientCert")}
        kind="certificate"
        loaded={!!p.clientCertPem}
        disabled={certsBlocked}
        hint={certsBlocked ? t("database.connections.advanced.clientCertSqlServer") : undefined}
        onLoad={(clientCertPem) => updateProfile({ clientCertPem })}
        onRemove={() => updateProfile({ clientCertPem: undefined })}
        onError={onError}
      />
      <PemField
        label={t("database.connections.advanced.clientKey")}
        kind="privateKey"
        loaded={draft.clientKey.mode === "set"}
        saved={draft.clientKey.mode === "keep"}
        disabled={certsBlocked}
        hint={t("database.connections.advanced.clientKeyHint")}
        onLoad={(value) => update({ clientKey: { mode: "set", value } })}
        onRemove={() => update({ clientKey: { mode: "forget" } })}
        onError={onError}
      />
      {!certsBlocked && <Hint>{t("database.connections.advanced.clientCertHint")}</Hint>}
    </CollapsibleSection>
  );
}
