import { useTranslation } from "react-i18next";
import { useSnippetRunStore } from "@/stores/snippetRunStore";
import type { Snippet } from "@/types";

/** The menu entry that shows a snippet's last background run; null when it runs in terminals. */
export function useLastSnippetRun(snippet: Snippet | undefined) {
  const { t } = useTranslation();
  const hasRun = useSnippetRunStore((s) => !!snippet && !!s.runs[snippet.id]);
  if (!snippet?.targets?.background) return null;
  return {
    label: t("snippets.runs.last"),
    icon: "lucide:list-checks",
    disabledReason: hasRun ? undefined : t("snippets.runs.none"),
    open: () => useSnippetRunStore.getState().show(snippet.id),
  };
}
