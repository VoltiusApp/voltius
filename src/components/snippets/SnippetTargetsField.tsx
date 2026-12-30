import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChoiceButtons } from "@/components/shared/ChoiceButtons";
import { FormHint } from "@/components/shared/FormHint";
import { HostMultiSelect } from "@/components/shared/HostMultiSelect";
import { formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import TagSelector from "@/components/shared/TagSelector";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useConnectCheck } from "@/hooks/useCanConnect";
import { hasSavedTargets, hostNames, savedTargetHosts } from "@/services/snippetTargets";
import { useTeamStore } from "@/stores/teamStore";
import type { SnippetTargets } from "@/types";
import { toggledList } from "@/utils/toggled";

const NONE: SnippetTargets = { connection_ids: [], tags: [] };

export function SnippetTargetsField({ value = NONE, vaultId, onChange }: {
  value?: SnippetTargets;
  vaultId: string;
  onChange: (value: SnippetTargets | undefined) => void;
}) {
  const { t } = useTranslation();
  const connections = useAllConnections();
  const inTeam = useTeamStore((s) => s.teams.some((team) => team.id === vaultId));
  const [saved, setSaved] = useState(hasSavedTargets({ targets: value }));
  // Teammates only see their team's hosts, so a team snippet can only name those.
  const hostVault = inTeam ? vaultId : undefined;
  const mayConnect = useConnectCheck();
  const hosts = savedTargetHosts({ targets: value, vault_id: vaultId }, connections.filter(mayConnect));

  return (
    <>
      <ChoiceButtons
        options={[
          { value: "ask", label: t("snippets.targets.ask") },
          { value: "saved", label: t("snippets.targets.saved") },
        ]}
        value={saved ? "saved" : "ask"}
        onChange={(v) => { setSaved(v === "saved"); if (v === "ask") onChange(undefined); }}
      />
      <FormHint>
        {!saved ? t("snippets.targets.askHint")
          : hosts.length > 0 ? t("snippets.targets.savedHint", { hosts: hostNames(hosts) })
          : t("snippets.targets.pickHint")}
      </FormHint>
      {saved && (
        <>
          <div>
            <label className={formLabelClass} style={formLabelStyle}>{t("snippets.targets.hostsLabel")}</label>
            <HostMultiSelect
              vaultId={hostVault}
              hosts={connections}
              selected={value.connection_ids}
              blockOf={(c) => (mayConnect(c) ? null : t("common.error.connectNotAllowed"))}
              onToggle={(id) => onChange({ ...value, connection_ids: toggledList(value.connection_ids, id) })}
            />
          </div>
          <div>
            <label className={formLabelClass} style={formLabelStyle}>{t("snippets.targets.tagsLabel")}</label>
            <TagSelector value={value.tags} vaultId={hostVault} onChange={(tags) => onChange({ ...value, tags })} />
          </div>
        </>
      )}
    </>
  );
}
