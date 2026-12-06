import { useMemo } from "react";
import type { DbToolOptions, DbToolTab } from "@/lib/database/tools";
import { useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";

type PrefsKey = "monitor" | "users";
type PrefsOf<K extends PrefsKey> = NonNullable<DbToolTab[K]>;

/** A tool tab's saved preferences: `kind` is both the tool and the `DbToolTab` field holding them. */
export function toolPrefs<K extends PrefsKey>(kind: K, normalize: (saved: DbToolTab[K]) => PrefsOf<K>) {
  const tabIn = (sessions: Record<string, DbSessionState>, sessionId: string, tabId: string) => {
    const tab = sessions[sessionId]?.tabs.find((t) => t.id === tabId);
    return tab?.tool?.kind === kind ? tab : undefined;
  };
  const tab = (sessionId: string, tabId: string) => tabIn(useDatabaseStore.getState().sessions, sessionId, tabId);
  const read = (sessionId: string, tabId: string): PrefsOf<K> => normalize(tab(sessionId, tabId)?.tool?.[kind]);
  return {
    tabIn,
    tab,
    read,
    set: (sessionId: string, tabId: string, change: Partial<PrefsOf<K>>) => {
      if (!tab(sessionId, tabId)) return;
      useDatabaseStore.getState().setToolOptions(sessionId, tabId, { [kind]: { ...read(sessionId, tabId), ...change } } as DbToolOptions);
    },
    usePrefs: (sessionId: string, tabId: string): PrefsOf<K> => {
      const saved = useDatabaseStore((s) => tabIn(s.sessions, sessionId, tabId)?.tool?.[kind]);
      return useMemo(() => normalize(saved), [saved]);
    },
  };
}
