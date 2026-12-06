import { useTranslation } from "react-i18next";
import { canonicalDatabase, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { MAX_PINNED_OBJECTS, hostObjects, useDatabaseWorkbenchStore } from "@/stores/databaseWorkbenchStore";
import { objectKey, objectRef, sameObject, type DbObjectKey, type SchemaObject } from "@/lib/database/schemaObjects";
import { savedObject, type SavedObject } from "@/lib/database/savedObjects";
import type { MoreDatabases } from "@/lib/database/objectSearch";
import type { TableRef } from "@/lib/database/sql";
import type { DbTableNode } from "@/services/database";
import { writeClipboard } from "@/utils/clipboard";
import type { ActionChoice } from "./ExportControls";

type Landing = "query" | "results";

export function useObjectChoices(sessionId: string, connected: boolean, onOpened?: (view: Landing) => void) {
  const { t } = useTranslation();
  const openTable = useDatabaseStore((s) => s.openTable);
  const openDefinition = useDatabaseStore((s) => s.openDefinition);
  const loadObjectNames = useDatabaseStore((s) => s.loadObjectNames);
  const session = useDbSession(sessionId);
  const hostId = session?.hostId ?? null;
  const { pinned } = useDatabaseWorkbenchStore((s) => hostObjects(s.objects, hostId));
  const togglePin = useDatabaseWorkbenchStore((s) => s.togglePin);

  const openTableChoice = (table: TableRef, database: string | null, kind?: DbTableNode["kind"], disabledReason?: string): ActionChoice => ({
    key: "open",
    label: t("database.export.openTable"),
    icon: "lucide:play",
    disabledReason,
    run: () => { void openTable(sessionId, table, "data", database, kind); onOpened?.("results"); },
  });

  const showDefinition = (object: SchemaObject, database: string | null) => {
    const ref = objectRef(object);
    if (!ref || !connected) return;
    void openDefinition(sessionId, database, ref);
    onOpened?.("query");
  };

  const definitionChoice = (object: SchemaObject, database: string | null, blocked?: string): ActionChoice => ({
    key: "definition",
    label: t("database.workspace.explorer.showDefinition"),
    icon: "lucide:code",
    disabledReason: blocked ?? (connected ? undefined : t("database.workspace.status.disconnected")),
    run: () => showDefinition(object, database),
  });

  const pinChoice = (key: DbObjectKey): ActionChoice => {
    const own = session ? { ...key, database: canonicalDatabase(session, key.database) } : key;
    const isPinned = pinned.some((k) => sameObject(k, own));
    return {
      key: "pin",
      label: t(isPinned ? "database.workspace.explorer.unpin" : "database.workspace.explorer.pin"),
      icon: isPinned ? "lucide:pin-off" : "lucide:pin",
      disabledReason: !hostId
        ? t("database.workspace.explorer.pinUnavailable")
        : isPinned || pinned.length < MAX_PINNED_OBJECTS ? undefined : t("database.workspace.explorer.pinLimit", { n: MAX_PINNED_OBJECTS }),
      run: () => { if (hostId) togglePin(hostId, own); },
    };
  };

  const copyChoice = (name: string): ActionChoice =>
    ({ key: "copy", label: t("database.workspace.explorer.copyName"), icon: "lucide:copy", run: () => void writeClipboard(name) });

  const objectChoices = (object: SchemaObject, database: string | null): ActionChoice[] => [
    definitionChoice(object, database),
    pinChoice(objectKey(object, database)),
    copyChoice(object.node.name),
    ...(object.kind === "trigger" ? [openTableChoice({ schema: object.schema, table: object.node.table }, database)] : []),
  ];

  const openWhenLoaded = async (key: DbObjectKey) => {
    await loadObjectNames(sessionId, [key.database]);
    const now = savedObject(useDatabaseStore.getState().sessions[sessionId], key);
    if (now.state === "found") showDefinition(now.object, key.database);
  };

  // Only a table opens by its key alone: a routine's key can't tell a function from a procedure.
  const openChoice = ({ key, object, state }: SavedObject): ActionChoice => {
    const missing = state === "missing" ? t("database.workspace.explorer.notFound") : undefined;
    if (object.kind === "table" || object.kind === "view") {
      return openTableChoice({ schema: object.schema, table: object.node.name }, key.database, object.kind, missing);
    }
    const blocked = missing ?? (state === "loading" ? t("database.workspace.explorer.loadingDetails") : undefined);
    const choice = definitionChoice(object, key.database, blocked);
    return state === "unloaded" || state === "failed" ? { ...choice, run: () => void openWhenLoaded(key) } : choice;
  };

  const savedChoices = (saved: SavedObject): ActionChoice[] => [openChoice(saved), pinChoice(saved.key), copyChoice(saved.object.node.name)];

  const openSaved = (saved: SavedObject) => {
    const open = openChoice(saved);
    if (!open.disabledReason) open.run();
  };

  const searchMore = ({ databases, progress }: MoreDatabases) => {
    if (connected && !progress && databases.length) void loadObjectNames(sessionId, databases);
  };

  return { openTableChoice, objectChoices, showDefinition, pinChoice, savedChoices, openChoice, openSaved, searchMore };
}
