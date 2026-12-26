import { useTranslation } from "react-i18next";
import { FormSelect } from "@/components/shared/FormSelect";
import type { TelnetLocalEcho } from "@/types";

/** Unset follows the server's echo negotiation; "on" and "off" override it. */
const AUTO = "auto";
const CHOICES = [AUTO, "on", "off"] as const;

interface Props {
  value: TelnetLocalEcho | undefined;
  onChange: (value: TelnetLocalEcho | undefined) => void;
}

export default function LocalEchoSelector({ value, onChange }: Props) {
  const { t } = useTranslation();
  return (
    <div data-local-echo>
      <FormSelect
        value={value ?? AUTO}
        title={t("connections.localEcho.title")}
        ariaLabel={t("connections.localEcho.title")}
        options={CHOICES.map((key) => ({
          value: key,
          label: t(`connections.localEcho.options.${key}`),
          sublabel: t(`connections.localEcho.hints.${key}`),
        }))}
        onChange={(v) => onChange(v === AUTO ? undefined : (v as TelnetLocalEcho))}
      />
    </div>
  );
}
