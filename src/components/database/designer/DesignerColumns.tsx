import {
  ENGINE_TEXT_TYPE, addColumn, generatedAs, identityLocked, moveColumn, updateColumn, type ColumnPatch, type DraftColumn,
  type TableDraft,
} from "@/lib/database/designModel";
import type { DbTableDetails } from "@/services/database";
import type { DatabaseEngine } from "@/types";
import { useListReorder } from "@/hooks/useListReorder";
import { ReorderHandle } from "@/components/shared/reorder";
import {
  ACTION_COLUMN, DesignRow, DesignSection, DraftInput, SwitchCell, blankToNull, frozen, useDesignText, type DraftEdit, type Lock,
} from "./designerParts";
import { TypeInput } from "./TypeInput";

const TEMPLATE = `minmax(8rem, 1.2fr) minmax(8rem, 1fr) auto minmax(7rem, 1fr) auto minmax(7rem, 1fr) ${ACTION_COLUMN}`;

export function DesignerColumns({ draft, details, engine, edit, issues, commentLock }: {
  draft: TableDraft; details: DbTableDetails | null; engine: DatabaseEngine; edit: DraftEdit; issues: ReadonlyMap<string, string>; commentLock: Lock;
}) {
  const { t, head } = useDesignText();
  const creating = draft.originalName === null;
  const dnd = useListReorder(draft.columns.map((c) => ({ id: c.key })), (next) => {
    const at = (key: string) => draft.columns.findIndex((c) => c.key === key);
    const moves = next.map((c, i) => ({ key: c.id, delta: i - at(c.id) }));
    const moved = moves.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
    edit((d) => moveColumn(d, moved.key, moved.delta));
  });
  return (
    <DesignSection
      sectionKey="columns"
      label={t("database.table.columns")}
      heads={[t("database.table.head.name"), t("database.table.head.type"), head("notNull"), head("default"), head("identity"), head("comment"), ""]}
      template={TEMPLATE}
      add={{ label: t("database.design.add.column"), onAdd: () => edit((d) => addColumn(d, { typeName: ENGINE_TEXT_TYPE[engine] })) }}
      {...(creating ? dnd.containerProps : {})}
    >
      {draft.columns.map((c) => (
        <DesignRow
          key={c.key}
          kind="column"
          item={c}
          edit={edit}
          issue={issues.get(c.key)}
          drag={creating ? {
            props: dnd.rowProps(c.key),
            style: dnd.rowStyle(c.key),
            handle: <ReorderHandle handleProps={dnd.handleProps(c.key)} label={t("database.design.move")} />,
          } : undefined}
        >
          <ColumnFields column={c} engine={engine} edit={edit} commentLock={commentLock} generated={generatedAs(details, c)} />
        </DesignRow>
      ))}
    </DesignSection>
  );
}

function ColumnFields({ column: c, engine, edit, commentLock, generated }: {
  column: DraftColumn; engine: DatabaseEngine; edit: DraftEdit; commentLock: Lock; generated: string | null;
}) {
  const { t, head } = useDesignText();
  const set = (patch: ColumnPatch) => edit((d) => updateColumn(d, c.key, patch));
  const off = frozen(c);
  const fixed: Lock = off || (generated !== null && t("database.design.reason.generated"));
  const identity = identityLocked(engine, c);
  const modifiesComment = engine === "mysql" || engine === "mariadb";
  return (
    <>
      <DraftInput label={t("database.table.head.name")} value={c.name} lock={off} placeholder={t("database.design.placeholder.column")} onChange={(name) => set({ name })} />
      <TypeInput engine={engine} label={t("database.table.head.type")} value={c.typeName} lock={fixed} onChange={(typeName) => set({ typeName })} />
      <SwitchCell label={head("notNull")} checked={!c.nullable} lock={fixed} onChange={(on) => set({ nullable: !on })} />
      <DraftInput
        label={head("default")}
        value={generated ?? c.default ?? ""}
        lock={fixed}
        placeholder={t("database.design.placeholder.default")}
        title={t("database.design.defaultHint")}
        onChange={(v) => set({ default: blankToNull(v) })}
      />
      <SwitchCell label={head("identity")} checked={c.identity} lock={fixed || (identity ? t(identity) : false)} onChange={(on) => set({ identity: on })} />
      <DraftInput label={head("comment")} value={c.comment ?? ""} lock={modifiesComment ? fixed || commentLock : off || commentLock} onChange={(v) => set({ comment: blankToNull(v) })} />
    </>
  );
}
