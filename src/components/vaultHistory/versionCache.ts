import type { loadVersion } from "@/services/vaultHistory/api";

export type LoadedVersion = Awaited<ReturnType<typeof loadVersion>>;

/**
 * Downloaded versions: the selected one plus the `others` used most recently. Loads in flight are
 * shared; a failed one is dropped so the next request retries it.
 */
export function versionCache(load: (id: string) => Promise<LoadedVersion>, others = 5) {
  const entries = new Map<string, Promise<LoadedVersion>>();
  let selected: string | null = null;

  const evict = () => {
    const limit = others + (selected !== null && entries.has(selected) ? 1 : 0);
    for (const id of entries.keys()) {
      if (entries.size <= limit) return;
      if (id !== selected) entries.delete(id);
    }
  };

  return {
    get(id: string): Promise<LoadedVersion> {
      let p = entries.get(id);
      if (p) {
        entries.delete(id);
      } else {
        const loading = load(id);
        loading.catch(() => {
          if (entries.get(id) === loading) entries.delete(id);
        });
        p = loading;
      }
      entries.set(id, p);
      evict();
      return p;
    },
    select(id: string | null) {
      selected = id;
      evict();
    },
  };
}

export type VersionCache = ReturnType<typeof versionCache>;
