import { useTranslation } from "react-i18next";
import { FormSection, formIdentifierProps } from "@/components/shared/Panel";
import { FieldRow, TextField } from "./fields";
import { RouteField } from "./RouteField";
import type { SectionProps } from "./types";

export function ServerSection({ draft, update, updateProfile }: SectionProps) {
  const { t } = useTranslation();
  const p = draft.profile;
  return (
    <FormSection label={t("database.connections.form.sections.server")}>
      <RouteField
        route={draft.route}
        onChange={(route) =>
          update(route ? { route } : { route, profile: { ...draft.profile, tlsServerName: undefined } })
        }
      />
      <FieldRow>
        <TextField
          label={t("database.connections.form.host")}
          required
          value={p.host}
          maxLength={253}
          placeholder={draft.route ? "10.0.0.5" : "db.example.com"}
          {...formIdentifierProps}
          onChange={(e) => updateProfile({ host: e.target.value })}
        />
        <TextField
          label={t("database.connections.form.port")}
          type="number"
          min={1}
          max={65535}
          required
          value={p.port || ""}
          onChange={(e) => updateProfile({ port: Number(e.target.value) })}
        />
      </FieldRow>
      <FieldRow wide="1fr 1fr">
        <TextField
          label={t("database.connections.form.database")}
          required
          value={p.database}
          maxLength={512}
          {...formIdentifierProps}
          onChange={(e) => updateProfile({ database: e.target.value })}
        />
        <TextField
          label={t("database.connections.form.user")}
          required
          value={p.user}
          maxLength={256}
          autoComplete="off"
          {...formIdentifierProps}
          onChange={(e) => updateProfile({ user: e.target.value })}
        />
      </FieldRow>
    </FormSection>
  );
}
