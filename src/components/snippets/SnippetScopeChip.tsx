import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { HostScopeChip } from "@/components/shared/HostScopeChip";
import { TagBadge } from "@/components/shared/TagBadge";
import { useConnectableHosts } from "@/hooks/useCanConnect";
import { hostNames, savedTargetHosts } from "@/services/snippetTargets";
import type { Snippet } from "@/types";

const TAGS_SHOWN = 2;

export function SnippetScopeChip({ snippet }: { snippet: Snippet }) {
  const { t } = useTranslation();
  const hosts = savedTargetHosts(snippet, useConnectableHosts());
  const tags = [...new Set(snippet.targets?.tags.map(({ tag }) => tag))];
  const title = hosts.length > 0 ? t("snippets.targets.onlyOn", { hosts: hostNames(hosts) }) : t("snippets.targets.noneLeft");
  return (
    <span className="flex items-center gap-1 shrink-0" title={title}>
      {tags.slice(0, TAGS_SHOWN).map((tag) => (
        <TagBadge key={tag} tag={tag} className="flex items-center gap-1 text-3xs font-medium leading-none">
          <Icon icon="lucide:target" width={9} />
          <span className="truncate max-w-24">{tag}</span>
        </TagBadge>
      ))}
      {tags.length > TAGS_SHOWN && <span className="text-3xs text-(--t-text-dim)">+{tags.length - TAGS_SHOWN}</span>}
      <HostScopeChip label={t("snippets.targets.count", { count: hosts.length })} title={title} />
    </span>
  );
}
