import { useTranslation } from "react-i18next";
import { addIndex, updateIndex, type IndexPatch, type TableDraft } from "@/lib/database/designModel";
import { DesignRow, DesignSection, DraftInput, ItemColumns, SwitchCell, frozen, type DraftEdit } from "./designerParts";

const TEMPLATE = "minmax(8rem, 1fr) minmax(12rem, 3fr) auto auto";

export function DesignerIndexes({ draft, edit, issues }: { draft: TableDraft; edit: DraftEdit; issues: ReadonlyMap<string, string> }) {
  const { t } = useTranslation();
  const head = (key: string) => t(`database.table.head.${key}`);
  const unique = t("database.design.head.unique");
  return (
    <DesignSection
      sectionKey="indexes"
      label={t("database.table.indexes")}
      heads={[head("name"), head("columns"), unique, ""]}
      template={TEMPLATE}
      add={{ label: t("database.design.add.index"), onAdd: () => edit((d) => addIndex(d)) }}
    >
      {draft.indexes.map((i) => {
        const set = (patch: IndexPatch) => edit((d) => updateIndex(d, i.key, patch));
        const off = frozen(i);
        return (
          <DesignRow key={i.key} kind="index" item={i} edit={edit} issue={issues.get(i.key)}>
            <DraftInput label={head("name")} value={i.name} lock={off} placeholder={t("database.design.placeholder.index")} onChange={(name) => set({ name })} />
            <ItemColumns draft={draft} item={i} onChange={(columns) => set({ columns })} />
            <SwitchCell label={unique} checked={i.unique} lock={off} onChange={(on) => set({ unique: on })} />
          </DesignRow>
        );
      })}
    </DesignSection>
  );
}
