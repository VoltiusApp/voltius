import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  addConstraint, selfReference, setPrimaryKey, updateConstraint, type ConstraintPatch, type DraftConstraint, type DraftReference, type TableDraft,
} from "@/lib/database/designModel";
import { tableLabel, type TableRef } from "@/lib/database/sql";
import type { DbConstraintKind } from "@/services/database";
import type { DatabaseEngine } from "@/types";
import { FormSelect, type FormSelectOption } from "@/components/shared/FormSelect";
import { ColumnsSelect, DesignRow, DesignSection, DraftInput, ItemColumns, columnChoices, frozen, type DraftEdit } from "./designerParts";

export interface TargetTable extends TableRef { columns: string[] }

const NAMED = "minmax(8rem, 1fr) minmax(12rem, 3fr) auto";
const FOREIGN = "minmax(8rem, 1fr) minmax(8rem, 1fr) minmax(8rem, 1fr) minmax(8rem, 1fr) minmax(7rem, auto) minmax(7rem, auto) auto";
const ACTIONS = ["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"].map((a) => ({ value: a, label: a }));
const NO_ACTION = "NO ACTION";

type Editable = Exclude<DbConstraintKind, "exclusion">;

const patch = (edit: DraftEdit, c: DraftConstraint, change: ConstraintPatch) => edit((d) => updateConstraint(d, c.key, change));

interface KeysProps { draft: TableDraft; engine: DatabaseEngine; edit: DraftEdit; issues: ReadonlyMap<string, string>; tables: TargetTable[] }

export function DesignerKeys(props: KeysProps) {
  const { t } = useTranslation();
  const { draft, edit } = props;
  const keyed = draft.constraints.some((c) => c.kind === "primary_key" && !c.removed);
  const head = (key: string) => t(`database.design.head.${key}`);
  return (
    <>
      <Keys {...props} kinds={["primary_key"]} sectionKey="primaryKey" bodyHead={t("database.table.head.columns")} block={keyed ? t("database.design.reason.onePrimaryKey") : null}>
        {(c) => <ItemColumns draft={draft} item={c} onChange={(keys) => edit((d) => setPrimaryKey(d, keys))} />}
      </Keys>
      <Keys {...props} kinds={["unique"]} sectionKey="unique" bodyHead={t("database.table.head.columns")}>
        {(c) => <ItemColumns draft={draft} item={c} onChange={(keys) => patch(edit, c, { columns: keys })} />}
      </Keys>
      <Keys {...props} kinds={["foreign_key"]} sectionKey="foreignKey" bodyHead={t("database.table.head.columns")} template={FOREIGN}
        heads={[head("references"), head("referencedColumns"), head("onDelete"), head("onUpdate")]}>
        {(c) => <ForeignKeyFields {...props} constraint={c} />}
      </Keys>
      <Keys {...props} kinds={["check", "exclusion"]} sectionKey="check" bodyHead={head("expression")}>
        {(c) => (
          <DraftInput
            label={head("expression")}
            value={c.expression ?? ""}
            lock={frozen(c)}
            placeholder={t("database.design.placeholder.expression")}
            onChange={(expression) => patch(edit, c, { expression })}
          />
        )}
      </Keys>
    </>
  );
}

function Keys({ draft, edit, issues, kinds, sectionKey, bodyHead, heads = [], template = NAMED, block = null, children }: KeysProps & {
  kinds: DbConstraintKind[];
  sectionKey: "primaryKey" | "unique" | "foreignKey" | "check";
  bodyHead: string;
  heads?: string[];
  template?: string;
  block?: string | null;
  children: (c: DraftConstraint) => ReactNode;
}) {
  const { t } = useTranslation();
  const kind = kinds[0] as Editable;
  return (
    <DesignSection
      sectionKey={sectionKey}
      label={t(`database.design.section.${sectionKey}`)}
      heads={[t("database.table.head.name"), bodyHead, ...heads, ""]}
      template={template}
      add={{ label: t(`database.design.add.${sectionKey}`), block, onAdd: () => edit((d) => addConstraint(d, kind)) }}
    >
      {draft.constraints.filter((c) => kinds.includes(c.kind)).map((c) => (
        <DesignRow key={c.key} kind="constraint" item={c} edit={edit} issue={issues.get(c.key)}>
          <DraftInput
            label={t("database.table.head.name")}
            value={c.name ?? ""}
            lock={frozen(c)}
            placeholder={t("database.design.placeholder.autoName")}
            onChange={(name) => patch(edit, c, { name: name.trim() ? name : null })}
          />
          {children(c)}
        </DesignRow>
      ))}
    </DesignSection>
  );
}

const tableId = (ref: TableRef) => JSON.stringify([ref.schema, ref.table]);

function ForeignKeyFields({ draft, engine, edit, tables, constraint: c }: KeysProps & { constraint: DraftConstraint }) {
  const { t } = useTranslation();
  const head = (key: string) => t(`database.design.head.${key}`);
  const ref = c.references ?? { schema: draft.schema, table: "", columns: [], onDelete: null, onUpdate: null };
  const off = frozen(c);
  const setRef = (change: Partial<DraftReference>) => patch(edit, c, { references: { ...ref, ...change } });
  const own = draft.originalName === null ? null : { schema: draft.schema, table: draft.originalName };
  const self = own !== null && selfReference(own.schema, own.table, ref);
  const others = tables.filter((x) => !own || tableId(x) !== tableId(own));
  const listed: FormSelectOption[] = [
    ...(own ? [{ value: tableId(own), label: tableLabel(engine, { schema: draft.schema, table: draft.name || own.table }) }] : []),
    ...others.map((x) => ({ value: tableId(x), label: tableLabel(engine, x) })),
  ];
  const value = ref.table ? tableId(ref) : "";
  const options: FormSelectOption[] = [
    { value: "", label: t("database.design.pickTable"), disabled: true },
    ...listed,
    ...(value && !listed.some((o) => o.value === value) ? [{ value, label: tableLabel(engine, ref) }] : []),
  ];
  const targetColumns = others.find((x) => tableId(x) === value)?.columns ?? ref.columns;
  const targets = self ? columnChoices(t, draft.columns, ref.columns) : targetColumns.map((n) => ({ value: n, label: n }));
  const action = (key: "onDelete" | "onUpdate") => {
    const shown = ref[key] ?? NO_ACTION;
    return (
      <FormSelect compact ariaLabel={head(key)} value={shown} options={ACTIONS} disabled={off} onChange={(v) => { if (v !== shown) setRef({ [key]: v }); }} />
    );
  };
  return (
    <>
      <ItemColumns draft={draft} item={c} onChange={(columns) => patch(edit, c, { columns })} />
      <FormSelect
        compact
        ariaLabel={head("references")}
        value={value}
        options={options}
        disabled={off}
        onChange={(v) => {
          if (!v || v === value) return;
          const [schema, table] = JSON.parse(v) as [string, string];
          setRef({ schema, table, columns: [] });
        }}
      />
      <ColumnsSelect label={head("referencedColumns")} choices={targets} value={ref.columns} lock={off || !ref.table} onChange={(columns) => setRef({ columns })} />
      {action("onDelete")}
      {action("onUpdate")}
    </>
  );
}
