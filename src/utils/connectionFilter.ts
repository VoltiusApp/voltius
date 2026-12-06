import type { Connection } from "@/types";
import type { SortMode } from "@/components/shared/ToolbarViewControls";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { protocolLabel } from "@/utils/connectionType";
import { compareStrings } from "@/utils/localeFormat";
import { normalizeForSearch, searchMatcher } from "@/utils/search";

function typeWords(c: Connection): string[] {
  const type = c.connection_type ?? "ssh";
  const engine = type === "database" && c.database ? DATABASE_ENGINE[c.database.engine].label : "";
  const extra = type === "database" ? "db" : "";
  return `${type} ${protocolLabel(c)} ${engine} ${extra}`.split(/\s+/).filter(Boolean).map(normalizeForSearch);
}

/** Name, host and user contain the query, or a word of the host's type starts with it (`ftp`, `postgres`). */
export function matchesSearch(c: Connection, query: string): boolean {
  if (searchMatcher(query)(c.name, c.host, c.username)) return true;
  const q = normalizeForSearch(query.trim());
  return q.length >= 2 && typeWords(c).some((w) => w.startsWith(q));
}

export function compareConnections(a: Connection, b: Connection, sortMode: SortMode): number {
  switch (sortMode) {
    case "name-asc":  return compareStrings(a.name ?? a.host, b.name ?? b.host);
    case "name-desc": return compareStrings(b.name ?? b.host, a.name ?? a.host);
    case "newest":    return (b.created_at ?? "").localeCompare(a.created_at ?? "");
    case "oldest":    return (a.created_at ?? "").localeCompare(b.created_at ?? "");
    default:          return 0;
  }
}
