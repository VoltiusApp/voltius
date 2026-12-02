import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { FormSection } from "@/components/shared/Panel";
import { FormSelect } from "@/components/shared/FormSelect";
import { useDatabaseIdentities } from "@/lib/database/identities";
import { targetChanged } from "./draft";
import { FieldBlock, Hint, Notice, SwitchRow, TextField } from "./fields";
import type { SectionProps } from "./types";

export function CredentialsSection({
  draft,
  editing,
  update,
  updateProfile,
  onError,
  passwordRef,
}: SectionProps & { passwordRef: RefObject<HTMLInputElement | null> }) {
  const { t } = useTranslation();
  const identities = useDatabaseIdentities(draft.scope, onError);
  const savedPassword = !!editing?.hasPassword && draft.remember;
  const retype = savedPassword && !draft.password && !draft.identity && targetChanged(draft, editing);
  const options = [
    { value: "", label: t("database.connections.credentials.databasePassword") },
    ...(draft.identity && !identities.some((i) => i.id === draft.identity)
      ? [{ value: draft.identity, label: t("database.connections.credentials.unavailableIdentity") }]
      : []),
    ...identities.map((i) => ({ value: i.id, label: `${i.name} (${i.username})` })),
  ];
  return (
    <FormSection label={t("database.connections.form.sections.credentials")}>
      <FieldBlock label={t("database.connections.credentials.source")}>
        <FormSelect
          value={draft.identity}
          options={options}
          ariaLabel={t("database.connections.credentials.source")}
          onChange={(identity) => {
            const chosen = identities.find((i) => i.id === identity);
            update({ identity, password: "", remember: false });
            if (chosen && !draft.profile.user) updateProfile({ user: chosen.username });
          }}
        />
      </FieldBlock>
      {draft.identity ? (
        <Hint>{t("database.connections.credentials.identityHint")}</Hint>
      ) : (
        <>
          <TextField
            ref={passwordRef}
            label={t("database.connections.credentials.password")}
            type="password"
            autoComplete="new-password"
            value={draft.password}
            required={retype}
            placeholder={savedPassword ? t("database.connections.credentials.savedPlaceholder") : ""}
            onChange={(e) => update({ password: e.target.value })}
          />
          <SwitchRow
            label={t("database.connections.credentials.remember")}
            hint={t("database.connections.credentials.rememberHint")}
            checked={draft.remember}
            onChange={(remember) => update({ remember })}
          />
          {retype && <Notice tone="warning">{t("database.connections.credentials.retype")}</Notice>}
        </>
      )}
    </FormSection>
  );
}
