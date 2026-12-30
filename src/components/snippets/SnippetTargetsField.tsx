import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ChoiceButtons } from "@/components/shared/ChoiceButtons";
import { FormHint } from "@/components/shared/FormHint";
import { HostMultiSelect } from "@/components/shared/HostMultiSelect";
import { formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { TagPicker, type TagOption } from "@/components/shared/TagSelector";
import { useAllConnections } from "@/hooks/useAllConnections";
import { useConnectCheck } from "@/hooks/useCanConnect";
import { useVaultOptions } from "@/hooks/useVaultOptions";
import { hasSavedTargets, hostNames, savedTargetHosts, targetTagKey, targetableHosts, vaultIdOf, vaultIdOfTag } from "@/services/snippetTargets";
import { useTeamStore } from "@/stores/teamStore";
import type { SnippetTargetTag, SnippetTargets } from "@/types";
import { compareStrings } from "@/utils/localeFormat";
import { toggledList } from "@/utils/toggled";

const NONE: SnippetTargets = { connection_ids: [], tags: [] };

export function SnippetTargetsField({ value: targets, vaultId, needsTerminal, onChange }: {
  value?: SnippetTargets;
  vaultId: string;
  /** Why the snippet can't run in the background, if it can't. */
  needsTerminal?: string | null;
  onChange: (value: SnippetTargets | undefined) => void;
}) {
  const { t } = useTranslation();
  const connections = useAllConnections();
  const inTeam = useTeamStore((s) => s.teams.some((team) => team.id === vaultId));
  const saved = hasSavedTargets({ targets });
  const value = targets ?? NONE;
  // Teammates only see their team's hosts, so a team snippet can only name those.
  const hostVault = inTeam ? vaultId : undefined;
  const mayConnect = useConnectCheck();
  const background = !!value.background && !needsTerminal;
  const hosts = savedTargetHosts({ targets: value, vault_id: vaultId }, connections.filter(mayConnect));
  const vaults = useVaultOptions();

  const { options, chosen, tagOf } = useMemo(() => {
    const snippet = { vault_id: vaultId };
    const own = vaultIdOf(snippet);
    const names = new Map(vaults.map((v) => [v.id, v.name]));
    const tagOf = new Map<string, SnippetTargetTag>();
    const option = (target: SnippetTargetTag): TagOption => {
      const key = targetTagKey(target, snippet);
      tagOf.set(key, target);
      const id = vaultIdOfTag(target, snippet);
      return { key, tag: target.tag, vault: vaults.length > 1 && (!inTeam || id !== own) ? { id, name: names.get(id) ?? "" } : undefined };
    };
    // Always with its vault: moved elsewhere, the snippet must not pick up that vault's hosts.
    const found = targetableHosts(snippet, connections).flatMap((c) => c.tags.map((tag) => option({ tag, vault_id: vaultIdOf(c) })));
    return {
      options: [...new Map(found.map((o) => [o.key, o])).values()]
        .sort((a, b) => compareStrings(a.tag, b.tag) || compareStrings(a.vault?.name ?? "", b.vault?.name ?? "")),
      chosen: value.tags.map(option),
      tagOf,
    };
  }, [connections, vaults, inTeam, vaultId, value.tags]);

  return (
    <>
      <ChoiceButtons
        options={[
          { value: "ask", label: t("snippets.targets.ask") },
          { value: "saved", label: t("snippets.targets.saved") },
        ]}
        value={saved ? "saved" : "ask"}
        onChange={(v) => onChange(v === "saved" ? value : undefined)}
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
            <TagPicker
              value={chosen}
              options={options}
              onAdd={({ key }) => onChange({ ...value, tags: [...value.tags, tagOf.get(key)!] })}
              onRemove={({ key }) => onChange({ ...value, tags: value.tags.filter((tag) => targetTagKey(tag, { vault_id: vaultId }) !== key) })}
            />
          </div>
          <div>
            <label className={formLabelClass} style={formLabelStyle}>{t("snippets.targets.whereLabel")}</label>
            <ChoiceButtons
              options={[
                { value: "terminals", label: t("snippets.targets.inTerminals") },
                { value: "background", label: t("snippets.targets.inBackground"), reason: needsTerminal },
              ]}
              value={background ? "background" : "terminals"}
              onChange={(v) => onChange({ ...value, background: v === "background" || undefined })}
            />
          </div>
          <FormHint>{t(background ? "snippets.targets.backgroundHint" : "snippets.targets.terminalsHint")}</FormHint>
        </>
      )}
    </>
  );
}
