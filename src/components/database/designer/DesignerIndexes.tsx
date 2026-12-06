import { addIndex, updateIndex, type IndexPatch, type TableDraft } from "@/lib/database/designModel";
import {
  ACTION_COLUMN, DesignRow, DesignSection, DraftInput, ItemColumns, NAME_COLUMN, SwitchCell, frozen, useDesignText, type DraftEdit,
} from "./designerParts";

const TEMPLATE = `${NAME_COLUMN} minmax(12rem, 1fr) auto ${ACTION_COLUMN}`;

export function DesignerIndexes({ draft, edit, issues }: { draft: TableDraft; edit: DraftEdit; issues: ReadonlyMap<string, string> }) {
  const { t, head } = useDesignText();
  const name = t("database.table.head.name");
  const unique = head("unique");
  return (
    <DesignSection
      sectionKey="indexes"
      label={t("database.table.indexes")}
      heads={[name, t("database.table.head.columns"), unique, ""]}
      template={TEMPLATE}
      add={{ label: t("database.design.add.index"), onAdd: () => edit((d) => addIndex(d)) }}
    >
      {draft.indexes.map((i) => {
        const set = (patch: IndexPatch) => edit((d) => updateIndex(d, i.key, patch));
        const off = frozen(i);
        return (
          <DesignRow key={i.key} kind="index" item={i} edit={edit} issue={issues.get(i.key)}>
            <DraftInput label={name} value={i.name} lock={off} placeholder={t("database.design.placeholder.index")} onChange={(name) => set({ name })} />
            <ItemColumns draft={draft} item={i} onChange={(columns) => set({ columns })} />
            <SwitchCell label={unique} checked={i.unique} lock={off} onChange={(on) => set({ unique: on })} />
          </DesignRow>
        );
      })}
    </DesignSection>
  );
}
