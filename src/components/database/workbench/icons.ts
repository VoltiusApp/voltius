// Icon vocabulary of the workbench shell: object kinds, tab kinds and tools.
// The explorer, tab strip and command palette share it so an object looks the
// same everywhere.
import type { ObjectKind } from "@/lib/database/types";
import type { ToolKind, WorkbenchTab } from "@/stores/databaseWorkbenchStore";

export const OBJECT_KIND_ICON: Record<ObjectKind, string> = {
  table: "lucide:table-2",
  view: "lucide:eye",
  "materialized-view": "lucide:layers-3",
  function: "lucide:square-function",
  procedure: "lucide:workflow",
  trigger: "lucide:zap",
  sequence: "lucide:list-ordered",
};

export const TOOL_ICON: Record<ToolKind, string> = {
  "server-monitor": "lucide:activity",
  users: "lucide:users",
  "er-diagram": "lucide:network",
  "schema-diff": "lucide:git-compare",
  "data-diff": "lucide:git-compare-arrows",
  import: "lucide:file-input",
  dump: "lucide:file-output",
  restore: "lucide:archive-restore",
  "copy-table": "lucide:copy",
};

export const QUERY_ICON = "lucide:square-code";

export function tabIcon(tab: WorkbenchTab): string {
  if (tab.kind === "query") return QUERY_ICON;
  if (tab.kind === "tool") return TOOL_ICON[tab.tool];
  if (tab.view === "design") return "lucide:pencil-ruler";
  return OBJECT_KIND_ICON[tab.object.kind];
}
