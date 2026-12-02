// Context menus of the explorer: objects, schemas/folders, columns, keys and
// the session menu in the explorer header. Pure item builders; the Explorer
// supplies the handlers that need component state (dialogs, default schema).
import type { TFunction } from "i18next";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import type { ObjectRef } from "@/lib/database/types";
import { objectKey, useDatabaseWorkbench, type TableView, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { OBJECT_KIND_ICON, TOOL_ICON } from "../icons";
import { hasData, openNewTableTab, openQueryTab, openToolTab } from "../tabActions";
import {
  attempt,
  copyDdl,
  copyName,
  copyText,
  openTemplate,
  refresh,
  type TemplateKind,
} from "./objectActions";

export type ObjectDialogKind = "rename" | "duplicate" | "truncate" | "drop";

export interface MenuHandlers {
  open: (ref: ObjectRef, view?: TableView) => void;
  dialog: (kind: ObjectDialogKind, ref: ObjectRef) => void;
  disconnect: () => void;
}

const TEMPLATES: TemplateKind[] = ["select", "insert", "update", "delete", "count"];

function readOnlyReason(session: WorkbenchSession, t: TFunction): string | undefined {
  return session.writable ? undefined : t("database.workbench.explorer.readOnly");
}

function templateItems(session: WorkbenchSession, ref: ObjectRef, t: TFunction): ContextMenuItem[] {
  const kinds = ref.kind === "table" ? TEMPLATES : (["select", "count"] as TemplateKind[]);
  return kinds.map((kind) => ({
    label: t("database.workbench.explorer.templates." + kind),
    icon: "lucide:square-code",
    disabledReason: kind === "select" || kind === "count" ? undefined : readOnlyReason(session, t),
    onClick: () => attempt(() => openTemplate(session, ref, kind)),
  }));
}

function pinItem(session: WorkbenchSession, ref: ObjectRef, t: TFunction): ContextMenuItem {
  const key = objectKey(ref);
  const pinned = session.pinned.includes(key);
  return {
    label: t(pinned ? "database.workbench.explorer.unpin" : "database.workbench.explorer.pin"),
    icon: pinned ? "lucide:pin-off" : "lucide:pin",
    divider: true,
    onClick: () => useDatabaseWorkbench.getState().togglePin(session.id, key),
  };
}

function viewItems(ref: ObjectRef, h: MenuHandlers, t: TFunction, writable?: string): ContextMenuItem[] {
  const item = (view: TableView, icon: string, disabledReason?: string): ContextMenuItem => ({
    label: t("database.workbench.explorer.views." + view),
    icon,
    disabledReason,
    onClick: () => h.open(ref, view),
  });
  if (!hasData(ref.kind)) return [item("ddl", "lucide:code-xml")];
  const items = [
    item("data", OBJECT_KIND_ICON[ref.kind]),
    item("structure", "lucide:table-properties"),
  ];
  if (ref.kind === "table") items.push(item("design", "lucide:pencil-ruler", writable));
  items.push(item("ddl", "lucide:code-xml"));
  return items;
}

function dataItems(session: WorkbenchSession, ref: ObjectRef, h: MenuHandlers, t: TFunction): ContextMenuItem[] {
  const readOnly = readOnlyReason(session, t);
  const table = ref.kind === "table";
  const tool = (tool: "import" | "dump" | "copy-table", params: Record<string, unknown>, disabledReason?: string, divider?: boolean): ContextMenuItem => ({
    label: t("database.workbench.explorer.tools." + tool),
    icon: TOOL_ICON[tool],
    disabledReason,
    divider,
    onClick: () => openToolTab(session.id, tool, params, ref.name),
  });
  const dialog = (kind: ObjectDialogKind, icon: string, divider?: boolean): ContextMenuItem => ({
    label: t("database.workbench.explorer.actions." + kind),
    icon,
    danger: kind === "truncate" || kind === "drop",
    divider,
    disabledReason: readOnly,
    onClick: () => h.dialog(kind, ref),
  });
  const items: ContextMenuItem[] = [
    {
      label: t("database.workbench.explorer.newQuery"),
      icon: "lucide:square-code",
      divider: true,
      children: templateItems(session, ref, t),
    },
  ];
  if (table) items.push(tool("import", { object: ref }, readOnly, true));
  items.push(tool("dump", { objects: [ref] }, undefined, !table));
  if (table) items.push(tool("copy-table", { object: ref }));
  items.push(dialog("rename", "lucide:pencil", true));
  if (table) items.push(dialog("duplicate", "lucide:copy-plus"), dialog("truncate", "lucide:eraser"));
  items.push(dialog("drop", "lucide:trash-2"));
  return items;
}

export function objectMenu(
  session: WorkbenchSession,
  ref: ObjectRef,
  h: MenuHandlers,
  t: TFunction,
): ContextMenuItem[] {
  return [
    ...viewItems(ref, h, t, readOnlyReason(session, t)),
    {
      label: t("database.workbench.explorer.copyName"),
      icon: "lucide:clipboard-copy",
      divider: true,
      onClick: () => attempt(() => copyName(session, ref)),
    },
    {
      label: t("database.workbench.explorer.copyDdl"),
      icon: "lucide:clipboard-list",
      onClick: () => attempt(() => copyDdl(session, ref)),
    },
    ...(hasData(ref.kind) ? dataItems(session, ref, h, t) : []),
    pinItem(session, ref, t),
    {
      label: t("database.shared.refresh"),
      icon: "lucide:refresh-cw",
      onClick: () => refresh(session.id, ref.schema),
    },
  ];
}

export function schemaMenu(session: WorkbenchSession, schema: string, t: TFunction): ContextMenuItem[] {
  const tool = (kind: "er-diagram" | "dump" | "schema-diff", divider?: boolean): ContextMenuItem => ({
    label: t("database.workbench.explorer.tools." + kind),
    icon: TOOL_ICON[kind],
    divider,
    onClick: () => openToolTab(session.id, kind, { schema }, schema),
  });
  return [
    {
      label: t("database.workbench.explorer.newTable"),
      icon: "lucide:table-2",
      disabledReason: readOnlyReason(session, t),
      onClick: () => openNewTableTab(session.id, schema),
    },
    {
      label: t("database.workbench.tabs.newQuery"),
      icon: "lucide:square-code",
      onClick: () => openQueryTab(session.id),
    },
    { label: t("database.shared.refresh"), icon: "lucide:refresh-cw", onClick: () => refresh(session.id, schema) },
    tool("er-diagram", true),
    tool("dump"),
    tool("schema-diff"),
  ];
}

/** "Copy <name>" for columns, indexes and foreign keys. */
export function copyItem(name: string, t: TFunction): ContextMenuItem {
  return {
    label: t("database.workbench.explorer.copyNamed", { name }),
    icon: "lucide:clipboard-copy",
    onClick: () => attempt(() => copyText(name)),
  };
}

export function sessionMenu(session: WorkbenchSession, h: MenuHandlers, t: TFunction): ContextMenuItem[] {
  const server = session.engine !== "sqlite";
  const tool = (kind: "server-monitor" | "users" | "restore" | "schema-diff" | "data-diff", disabledReason?: string): ContextMenuItem => ({
    label: t("database.workbench.tools." + kind),
    icon: TOOL_ICON[kind],
    disabledReason,
    onClick: () => openToolTab(session.id, kind),
  });
  const items: ContextMenuItem[] = [];
  if (server) items.push(tool("server-monitor"), tool("users"));
  items.push(
    tool("restore", readOnlyReason(session, t)),
    tool("schema-diff"),
    tool("data-diff"),
    {
      label: t("database.workbench.explorer.refreshAll"),
      icon: "lucide:refresh-cw",
      divider: true,
      onClick: () => refresh(session.id),
    },
    {
      label: t("database.workbench.session.disconnect"),
      icon: "lucide:unplug",
      danger: true,
      divider: true,
      onClick: h.disconnect,
    },
  );
  return items;
}
