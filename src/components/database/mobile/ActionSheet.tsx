import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { SheetActionRow } from "@/components/mobile/sheets/SheetActionRow";
import type { ActionChoice } from "../shared/ExportControls";

export function ActionSheet({ title, note, attr, choices, onClose }: {
  title: string; note?: string; attr: string; choices: ActionChoice[]; onClose: () => void;
}) {
  return (
    <BottomSheet title={title} onClose={onClose}>
      {note && <p className="px-3 pb-2 text-sm text-(--t-text-secondary)">{note}</p>}
      {choices.map((c) => (
        <SheetActionRow
          key={c.key}
          attr={attr}
          it={{ icon: c.icon, label: c.label, slug: c.key, disabledReason: c.disabledReason, danger: c.danger, onTap: () => { c.run(); onClose(); } }}
        />
      ))}
    </BottomSheet>
  );
}
