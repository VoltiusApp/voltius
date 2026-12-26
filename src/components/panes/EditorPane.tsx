import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { usePaneTabs } from "@/stores/editorStore";
import { EditorTabStrip } from "@/components/filetransfer/editor/EditorTabStrip";
import { EditorTabBodies } from "@/components/filetransfer/editor/EditorTabBodies";
import { EDITOR_ICON } from "@/lib/conceptIcons";

export function EditorPane({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const empty = usePaneTabs(sessionId).length === 0;
  return (
    <div className="absolute inset-0 flex flex-col bg-(--t-bg-base)">
      <EditorTabStrip pane={sessionId} />
      {empty ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-(--t-text-dim)">
          <Icon icon={EDITOR_ICON} width={22} />
          {t("panes.editor.empty")}
        </div>
      ) : <EditorTabBodies pane={sessionId} />}
    </div>
  );
}
