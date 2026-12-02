// Pure view model of the connection library: search, tag filter, sort,
// folder groups and the Recent section.
import type { SavedConnection } from "@/lib/database/profiles";
import type { SortMode } from "@/components/shared/ToolbarViewControls";
import { databaseKey, metaOf, type LibraryMeta } from "./meta";
import type { RecentEntry } from "./recent";

export interface LibraryEntry {
  row: SavedConnection;
  key: string;
  meta: LibraryMeta;
  /** user@host:port, or the SQLite file path. */
  endpoint: string;
  engineLabel: string;
  environmentLabel: string;
  scopeName: string;
  /** Last time this device opened the profile, 0 when never. */
  lastUsed: number;
}

export interface Labels {
  engine: (row: SavedConnection) => string;
  environment: (meta: LibraryMeta) => string;
  scope: (scope: string) => string;
}

export function endpointOf(row: SavedConnection): string {
  const p = row.profile;
  return p.engine === "sqlite" ? (row.sqliteFile ?? "") : `${p.user}@${p.host}:${p.port}`;
}

export function buildEntries(
  rows: SavedConnection[],
  labels: Labels,
  recent: RecentEntry[],
): LibraryEntry[] {
  const used = new Map(recent.map((e) => [e.key, e.at]));
  return rows.map((row) => {
    const key = databaseKey(row);
    const meta = metaOf(row);
    return {
      row,
      key,
      meta,
      endpoint: endpointOf(row),
      engineLabel: labels.engine(row),
      environmentLabel: labels.environment(meta),
      scopeName: labels.scope(row.scope),
      lastUsed: used.get(key) ?? 0,
    };
  });
}

export function matchesQuery(entry: LibraryEntry, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return true;
  const fields = [
    entry.row.name,
    entry.row.profile.database,
    entry.engineLabel,
    entry.endpoint,
    entry.scopeName,
    entry.meta.folder,
    entry.environmentLabel,
    ...entry.meta.tags,
  ];
  return q
    .split(/\s+/)
    .every((word) => fields.some((field) => field.toLocaleLowerCase().includes(word)));
}

export function filterEntries(entries: LibraryEntry[], query: string, tags: string[]): LibraryEntry[] {
  return entries.filter(
    (entry) => matchesQuery(entry, query) && tags.every((tag) => entry.meta.tags.includes(tag)),
  );
}

const byName = (a: LibraryEntry, b: LibraryEntry) =>
  a.row.name.localeCompare(b.row.name, undefined, { sensitivity: "base", numeric: true });

/** "newest"/"oldest" order by last use on this device (profiles carry no creation date). */
export function sortEntries(entries: LibraryEntry[], mode: SortMode): LibraryEntry[] {
  const sorted = [...entries];
  switch (mode) {
    case "name-desc":
      return sorted.sort((a, b) => byName(b, a));
    case "newest":
      return sorted.sort((a, b) => b.lastUsed - a.lastUsed || byName(a, b));
    case "oldest":
      return sorted.sort((a, b) => a.lastUsed - b.lastUsed || byName(a, b));
    default:
      return sorted.sort(byName);
  }
}

export interface FolderGroup {
  /** "" holds the profiles without a folder. */
  folder: string;
  entries: LibraryEntry[];
}

/** Folder groups sorted by name; profiles without a folder come last. */
export function groupByFolder(entries: LibraryEntry[]): FolderGroup[] {
  const groups = new Map<string, LibraryEntry[]>();
  for (const entry of entries) {
    const list = groups.get(entry.meta.folder) ?? [];
    groups.set(entry.meta.folder, [...list, entry]);
  }
  return [...groups.entries()]
    .map(([folder, list]) => ({ folder, entries: list }))
    .sort((a, b) =>
      a.folder === "" ? 1 : b.folder === "" ? -1 : a.folder.localeCompare(b.folder, undefined, { numeric: true }),
    );
}

/** Below this many connections the whole library is in view, so a recent section would only repeat it. */
export const RECENT_SECTION_MIN = 8;

export function showsRecentSection(entries: readonly LibraryEntry[], filtered: boolean): boolean {
  return !filtered && entries.length >= RECENT_SECTION_MIN;
}

export function recentEntries(entries: LibraryEntry[], limit = 5): LibraryEntry[] {
  return entries
    .filter((e) => e.lastUsed > 0)
    .sort((a, b) => b.lastUsed - a.lastUsed)
    .slice(0, limit);
}

export function tagSummary(entries: LibraryEntry[]): { tags: string[]; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  for (const entry of entries) for (const tag of entry.meta.tags) counts[tag] = (counts[tag] ?? 0) + 1;
  return { tags: Object.keys(counts).sort((a, b) => a.localeCompare(b)), counts };
}

export function folderNames(rows: SavedConnection[]): string[] {
  return [...new Set(rows.map((r) => metaOf(r).folder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function tagNames(rows: SavedConnection[]): string[] {
  return [...new Set(rows.flatMap((r) => metaOf(r).tags))].sort((a, b) => a.localeCompare(b));
}
