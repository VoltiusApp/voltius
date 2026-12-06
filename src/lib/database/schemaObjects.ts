import type { TFunction } from "i18next";
import type {
  DbConstraintDetail, DbIndexDetail, DbObjectRef, DbRoutineNode, DbSchemaNode, DbSchemaTree, DbSequenceNode, DbTableDetails, DbTableNode, DbTriggerNode,
} from "@/services/database";
import { FOLDER_ICON_COLOR } from "@/lib/conceptIcons";
import type { TableRef } from "./sql";

export const ruleLabels = (t: TFunction, onDelete: string | null | undefined, onUpdate: string | null | undefined): string[] => [
  onDelete && t("database.table.relations.onDelete", { rule: onDelete }),
  onUpdate && t("database.table.relations.onUpdate", { rule: onUpdate }),
].filter((label): label is string => !!label);

export type SchemaObject =
  | { kind: "table" | "view"; schema: string; node: DbTableNode }
  | { kind: "routine"; schema: string; node: DbRoutineNode }
  | { kind: "trigger"; schema: string; node: DbTriggerNode }
  | { kind: "sequence"; schema: string; node: DbSequenceNode };

export interface SchemaFolder {
  kind: SchemaObject["kind"];
  labelKey: string;
  defaultOpen: boolean;
  items: SchemaObject[];
}

export const CONSTRAINT_ICON: Record<DbConstraintDetail["kind"], string> = {
  primary_key: "lucide:key-round",
  unique: "lucide:fingerprint",
  foreign_key: "lucide:link",
  check: "lucide:shield-check",
  exclusion: "lucide:split",
};

export const indexIcon = (i: Pick<DbIndexDetail, "primary">) => (i.primary ? "lucide:key-round" : "lucide:list-tree");

export const TRIGGER_ICON = "lucide:zap";

export const signature = ({ name, arguments: args }: Pick<DbObjectRef, "name" | "arguments">): string =>
  args !== null ? `${name}(${args})` : name;

export const objectLabel = (o: SchemaObject): string => (o.kind === "routine" ? signature(o.node) : o.node.name);

export const objectId = (o: SchemaObject): string =>
  `${o.kind === "routine" ? o.node.kind : o.kind}:${o.schema}.${objectLabel(o)}${o.kind === "trigger" ? `@${o.node.table}` : ""}`;

export const tableIcon = (table: Pick<DbTableNode, "kind">) => (table.kind === "view" ? "lucide:eye" : "lucide:table");

export function objectIcon(o: SchemaObject): string {
  switch (o.kind) {
    case "table":
    case "view": return tableIcon(o.node);
    case "routine": return o.node.kind === "procedure" ? "lucide:workflow" : "lucide:square-function";
    case "trigger": return TRIGGER_ICON;
    case "sequence": return "lucide:list-ordered";
  }
}

/** `full` adds a trigger's timing, too long for its row but fine for a tooltip. */
export function objectDetail(o: SchemaObject, full = false): string | null {
  switch (o.kind) {
    case "routine": return o.node.returns;
    case "trigger": return full ? [o.node.timing, o.node.table].filter(Boolean).join(" · ") : o.node.table;
    case "sequence": return o.node.type_name;
    default: return null;
  }
}

export function objectRef(o: SchemaObject): DbObjectRef | null {
  switch (o.kind) {
    case "routine": return { schema: o.schema, name: o.node.name, kind: o.node.kind, arguments: o.node.arguments, table: null };
    case "trigger": return { schema: o.schema, name: o.node.name, kind: "trigger", arguments: null, table: o.node.table };
    case "sequence": return { schema: o.schema, name: o.node.name, kind: "sequence", arguments: null, table: null };
    default: return null;
  }
}

/** Identifies an object across loads; `database` null is the host's own. */
export interface DbObjectKey {
  database: string | null;
  schema: string;
  kind: SchemaObject["kind"];
  name: string;
  arguments: string | null;
  table: string | null;
}

const KEY_FIELDS = Object.keys(
  { database: 0, schema: 0, kind: 0, name: 0, arguments: 0, table: 0 } satisfies Record<keyof DbObjectKey, 0>,
) as (keyof DbObjectKey)[];

export const sameObject = (a: DbObjectKey, b: DbObjectKey) => KEY_FIELDS.every((k) => a[k] === b[k]);

export const tableObjectKey = (ref: TableRef, kind: DbTableNode["kind"], database: string | null): DbObjectKey =>
  ({ database, schema: ref.schema, kind, name: ref.table, arguments: null, table: null });

export const refKey = (ref: DbObjectRef, database: string | null): DbObjectKey => ({
  database,
  schema: ref.schema,
  kind: ref.kind === "function" || ref.kind === "procedure" ? "routine" : ref.kind,
  name: ref.name,
  arguments: ref.arguments,
  table: ref.table,
});

export const objectKey = (o: SchemaObject, database: string | null): DbObjectKey =>
  o.kind === "table" || o.kind === "view"
    ? tableObjectKey({ schema: o.schema, table: o.node.name }, o.kind, database)
    : refKey(objectRef(o)!, database);

export function schemaObjects(schema: DbSchemaNode | undefined): SchemaObject[] {
  if (!schema) return [];
  const { name } = schema;
  return [
    ...schema.tables.map((node): SchemaObject => ({ kind: node.kind, schema: name, node })),
    ...schema.routines.map((node): SchemaObject => ({ kind: "routine", schema: name, node })),
    ...schema.triggers.map((node): SchemaObject => ({ kind: "trigger", schema: name, node })),
    ...schema.sequences.map((node): SchemaObject => ({ kind: "sequence", schema: name, node })),
  ];
}

export function findObject(tree: DbSchemaTree | null, key: DbObjectKey): SchemaObject | null {
  const schema = tree?.schemas.find((s) => s.name === key.schema);
  return schemaObjects(schema).find((o) => sameObject(objectKey(o, key.database), key)) ?? null;
}

export const objectMatches = (o: SchemaObject, needle: string) => objectLabel(o).toLowerCase().includes(needle.toLowerCase());

export function schemaFolders(schema: DbSchemaNode | undefined, needle = ""): SchemaFolder[] {
  const objects = schemaObjects(schema);
  const matching = needle ? objects.filter((o) => objectMatches(o, needle)) : objects;
  const defs: { kind: SchemaFolder["kind"]; labelKey: string; defaultOpen: boolean }[] = [
    { kind: "table", labelKey: "database.workspace.explorer.tables", defaultOpen: true },
    { kind: "view", labelKey: "database.workspace.explorer.views", defaultOpen: true },
    { kind: "routine", labelKey: "database.workspace.explorer.routines", defaultOpen: false },
    { kind: "trigger", labelKey: "database.workspace.explorer.triggers", defaultOpen: false },
    { kind: "sequence", labelKey: "database.workspace.explorer.sequences", defaultOpen: false },
  ];
  return defs
    .map((d) => ({ ...d, items: matching.filter((o) => o.kind === d.kind) }))
    .filter((f) => f.items.length > 0 || (!needle && f.kind === "table"));
}

export const tableTriggers = (schema: DbSchemaNode | undefined, table: string): DbTriggerNode[] =>
  schema?.triggers.filter((t) => t.table === table) ?? [];

export interface TableObjectItem {
  key: string;
  icon: string;
  iconColor?: string;
  label: string | null;
  detail: string;
  references: TableRef | null;
  trigger: DbTriggerNode | null;
}

export interface TableObjectFolder {
  kind: "keys" | "indexes" | "checks" | "triggers";
  labelKey: string;
  items: TableObjectItem[];
}

function constraintDetail(c: DbConstraintDetail): string {
  const cols = c.columns.join(", ");
  const target = c.references;
  if (c.kind === "foreign_key" && target) {
    return `${cols} → ${target.columns.length ? `${target.table}(${target.columns.join(", ")})` : target.table}`;
  }
  return c.kind === "check" || c.kind === "exclusion" ? c.definition : cols;
}

const constraintItem = (c: DbConstraintDetail, n: number): TableObjectItem => {
  const target = c.references;
  return {
    key: c.name ?? `#${n}`,
    icon: CONSTRAINT_ICON[c.kind],
    iconColor: c.kind === "primary_key" ? FOLDER_ICON_COLOR : undefined,
    label: c.name,
    detail: constraintDetail(c),
    references: target ? { schema: target.schema, table: target.table } : null,
    trigger: null,
  };
};

export function tableFolders(details: DbTableDetails, triggers: DbTriggerNode[]): TableObjectFolder[] {
  const keyed = details.constraints.map((c, n) => ({ c, n }));
  const folders: TableObjectFolder[] = [
    {
      kind: "keys",
      labelKey: "database.table.folder.keys",
      items: keyed.filter(({ c }) => c.kind === "primary_key" || c.kind === "unique" || c.kind === "foreign_key").map(({ c, n }) => constraintItem(c, n)),
    },
    {
      kind: "indexes",
      labelKey: "database.table.folder.indexes",
      items: details.indexes.map((i) => ({
        key: i.name,
        icon: indexIcon(i),
        iconColor: i.primary ? FOLDER_ICON_COLOR : undefined,
        label: i.name,
        detail: i.columns.join(", "),
        references: null,
        trigger: null,
      })),
    },
    {
      kind: "checks",
      labelKey: "database.table.folder.checks",
      items: keyed.filter(({ c }) => c.kind === "check" || c.kind === "exclusion").map(({ c, n }) => constraintItem(c, n)),
    },
    {
      kind: "triggers",
      labelKey: "database.table.folder.triggers",
      items: triggers.map((trigger) => ({
        key: trigger.name,
        icon: TRIGGER_ICON,
        label: trigger.name,
        detail: trigger.timing,
        references: null,
        trigger,
      })),
    },
  ];
  return folders.filter((f) => f.items.length > 0);
}
