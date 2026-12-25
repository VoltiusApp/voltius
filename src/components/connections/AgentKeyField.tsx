import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SshAgentLogin } from "@/types";
import { FormSelect } from "@/components/shared/FormSelect";
import { describeError } from "@/services/backendErrors";
import { sshAgentKeys, type AgentKey } from "@/services/sshAgent";
import { useIsMobile } from "@/utils/platform";

const ANY = "";

/** Which of the SSH agent's keys a host signs in with. */
export function AgentKeyField({ value, onChange }: {
  value: SshAgentLogin;
  onChange: (value: SshAgentLogin) => void;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [keys, setKeys] = useState<AgentKey[]>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    try {
      setKeys(await sshAgentKeys());
      setError(undefined);
    } catch (e) {
      setKeys(undefined);
      setError(describeError(e, t));
    }
  }, [t]);
  useEffect(() => {
    if (!isMobile) void load();
  }, [isMobile, load]);

  const chosen = value.key ?? ANY;
  const options = [
    { value: ANY, label: t("connections.sshAgent.anyKey") },
    ...(keys ?? []).map((k) => ({
      value: k.public_key,
      label: k.comment || k.fingerprint,
      sublabel: `${k.public_key.split(" ")[0]} ${k.fingerprint}`,
    })),
  ];
  const held = options.some((o) => o.value === chosen);
  // An agent out of reach says nothing about which keys it holds.
  const missing = !held && !!keys;
  if (!held) options.push({ value: chosen, label: `${chosen.split(" ")[0]} …${chosen.slice(-12)}`, sublabel: missing ? t("connections.sshAgent.notHeld") : "" });

  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <FormSelect
        value={chosen}
        options={options}
        onChange={(key) => onChange(key === ANY ? {} : { key })}
        ariaLabel={t("connections.sshAgent.option")}
        warning={missing}
        tooltip={missing ? t("connections.sshAgent.notHeld") : undefined}
      />
      {error && <p role="alert" className="text-xs text-(--t-status-error)">{error}</p>}
      <p className="text-xs text-(--t-text-dim)">
        {isMobile ? t("connections.sshAgent.desktopOnly") : t("connections.sshAgent.hint")}
        {!isMobile && (
          <button type="button" onClick={() => void load()} className="ml-1.5 text-(--t-accent) hover:underline">
            {t("connections.sshAgent.reload")}
          </button>
        )}
      </p>
    </div>
  );
}
