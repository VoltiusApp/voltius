import { useTranslation } from "react-i18next";
import {
  ENGINE_TEXT_TYPE, addColumn, identityLocked, moveColumn, updateColumn, type ColumnPatch, type DraftColumn, type TableDraft,
} from "@/lib/database/designModel";
import type { DatabaseEngine } from "@/types";
import { useListReorder } from "@/hooks/useListReorder";
import { ReorderHandle } from "@/components/shared/reorder";
import { DesignRow, DesignSection, DraftInput, SwitchCell, frozen, type DraftEdit, type Lock } from "./designerParts";
import { TypeInput } from "./TypeInput";

const TEMPLATE = "minmax(8rem, 1.2fr) minmax(8rem, 1fr) auto minmax(7rem, 1fr) auto minmax(7rem, 1fr) auto";

const blankToNull = (value: string) => (value.trim() ? value : null);

export function DesignerColumns({ draft, engine, edit, issues, commentLock }: {
  draft: TableDraft; engine: DatabaseEngine; edit: DraftEdit; issues: ReadonlyMap<string, string>; commentLock: Lock;
}) {
  const { t } = useTranslation();
  const head = (key: string) => t(`database.design.head.${key}`);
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
      heads={[...(creating ? [""] : []), t("database.table.head.name"), t("database.table.head.type"), head("notNull"), head("default"), head("identity"), head("comment"), ""]}
      template={creating ? `1rem ${TEMPLATE}` : TEMPLATE}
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
          drag={creating ? { props: dnd.rowProps(c.key), style: dnd.rowStyle(c.key) } : undefined}
        >
          {creating && <ReorderHandle handleProps={dnd.handleProps(c.key)} label={t("database.design.move")} />}
          <ColumnFields column={c} engine={engine} edit={edit} commentLock={commentLock} />
        </DesignRow>
      ))}
    </DesignSection>
  );
}

function ColumnFields({ column: c, engine, edit, commentLock }: { column: DraftColumn; engine: DatabaseEngine; edit: DraftEdit; commentLock: Lock }) {
  const { t } = useTranslation();
  const head = (key: string) => t(`database.design.head.${key}`);
  const set = (patch: ColumnPatch) => edit((d) => updateColumn(d, c.key, patch));
  const off = frozen(c);
  const identity = identityLocked(engine, c);
  return (
    <>
      <DraftInput label={t("database.table.head.name")} value={c.name} lock={off} placeholder={t("database.design.placeholder.column")} onChange={(name) => set({ name })} />
      <TypeInput engine={engine} label={t("database.table.head.type")} value={c.typeName} lock={off} onChange={(typeName) => set({ typeName })} />
      <SwitchCell label={head("notNull")} checked={!c.nullable} lock={off} onChange={(on) => set({ nullable: !on })} />
      <DraftInput
        label={head("default")}
        value={c.default ?? ""}
        lock={off}
        placeholder={t("database.design.placeholder.default")}
        title={t("database.design.defaultHint")}
        onChange={(v) => set({ default: blankToNull(v) })}
      />
      <SwitchCell label={head("identity")} checked={c.identity} lock={off || (identity ? t(identity) : false)} onChange={(on) => set({ identity: on })} />
      <DraftInput label={head("comment")} value={c.comment ?? ""} lock={off || commentLock} onChange={(v) => set({ comment: blankToNull(v) })} />
    </>
  );
}
