import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useAllSnippets } from "@/hooks/useAllSnippets";
import { useDatabaseStore, useDbConnected, useDbSession } from "@/stores/databaseStore";
import { hostObjects, useDatabaseWorkbenchStore } from "@/stores/databaseWorkbenchStore";
import { useObjectChoices } from "@/components/database/shared/useObjectChoices";
import { databaseOmniItems, type DatabaseOmniItem } from "./omniDatabase";

export interface DatabaseOmniPick { refused?: string; opened: boolean }

/** `sessionId` is "" unless the active session is a database's: then nothing is listed or loaded. */
export function useOmniDatabase(sessionId: string, query: string) {
  const { t } = useTranslation();
  const session = useDbSession(sessionId);
  const connected = useDbConnected(sessionId);
  const objects = useDatabaseWorkbenchStore((s) => hostObjects(s.objects, session?.hostId ?? null));
  const snippets = useAllSnippets();
  const openSavedQuery = useDatabaseStore((s) => s.openSavedQuery);
  const choices = useObjectChoices(sessionId, connected);
  const latestChoices = useRef(choices);
  useLayoutEffect(() => {
    latestChoices.current = choices;
  });
  const items = useMemo(
    () => (session ? databaseOmniItems(session, { query, objects, snippets }, t) : []),
    [session?.schemas, session?.objectNames, session?.nameSearch, session?.databases, session?.engine, session?.hostId, query, objects, snippets, t],
  );
  const disconnected = connected ? undefined : t("database.workspace.status.disconnected");

  const pick = useCallback((item: DatabaseOmniItem): DatabaseOmniPick => {
    switch (item.kind) {
      case "db-object": {
        const open = latestChoices.current.openChoice(item.saved);
        const refused = disconnected ?? open.disabledReason;
        if (!refused) open.run();
        return { refused, opened: !refused };
      }
      case "db-query":
        openSavedQuery(sessionId, item.query);
        return { opened: true };
      case "db-search-more":
        latestChoices.current.searchMore(item);
        return { refused: disconnected, opened: false };
    }
  }, [disconnected, openSavedQuery, sessionId]);

  return useMemo(() => ({ items, disconnected, pick }), [items, disconnected, pick]);
}
