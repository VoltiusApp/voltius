import { useTranslation } from "react-i18next";
import { FormSection, formIdentifierProps } from "@/components/shared/Panel";
import { FormSelect } from "@/components/shared/FormSelect";
import type { TlsMode } from "@/lib/database/types";
import { tlsModeOfProfile } from "./draft";
import { FieldBlock, Hint, Notice, TextField } from "./fields";
import { PemField } from "./PemField";
import type { SectionProps } from "./types";

const MODES: TlsMode[] = ["verify-full", "require", "disable"];

export function TransportSection({ draft, updateProfile, onError }: SectionProps) {
  const { t } = useTranslation();
  const p = draft.profile;
  const mode = tlsModeOfProfile(p);
  return (
    <FormSection label={t("database.connections.form.sections.transport")}>
      <FieldBlock label={t("database.connections.tls.mode")}>
        <FormSelect
          value={mode}
          ariaLabel={t("database.connections.tls.mode")}
          options={MODES.map((value) => ({ value, label: t("database.connections.tls.modes." + value) }))}
          onChange={(value) => updateProfile({ tlsMode: value as TlsMode, disableTls: value === "disable" })}
        />
      </FieldBlock>
      {mode === "require" && <Notice tone="warning">{t("database.connections.tls.requireWarning")}</Notice>}
      {mode === "disable" && (
        <Notice tone={draft.route ? "connecting" : "warning"}>
          {draft.route ? t("database.connections.tls.disabledViaSsh") : t("database.connections.tls.disabledWarning")}
          {p.engine === "sqlserver" && " " + t("database.connections.tls.sqlServerNote")}
        </Notice>
      )}
      {mode !== "disable" && (
        <>
          {draft.route && (
            <TextField
              label={t("database.connections.tls.serverName")}
              value={p.tlsServerName ?? ""}
              maxLength={253}
              placeholder={t("database.connections.tls.serverNamePlaceholder")}
              {...formIdentifierProps}
              onChange={(e) => updateProfile({ tlsServerName: e.target.value || undefined })}
            />
          )}
          <PemField
            label={t("database.connections.tls.ca")}
            kind="certificate"
            loaded={!!p.caPem}
            hint={mode === "require" ? t("database.connections.tls.caIgnored") : undefined}
            onLoad={(caPem) => updateProfile({ caPem })}
            onRemove={() => updateProfile({ caPem: undefined })}
            onError={onError}
          />
        </>
      )}
      {mode === "verify-full" && !p.caPem && <Hint>{t("database.connections.tls.systemTrust")}</Hint>}
    </FormSection>
  );
}
