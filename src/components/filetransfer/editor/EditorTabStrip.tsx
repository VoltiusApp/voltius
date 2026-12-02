import { Fragment, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useEditorStore, type EditorTab } from "@/stores/editorStore";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { tabIcon } from "./tabIcon";
import { startTabDragGesture, useTabDragSemantic } from "./tabDrag";
import { PaneTab, PaneTabStrip, paneTabStyle } from "@/components/shared/PaneTabStrip";
import { baseName } from "@/components/filetransfer/moveTargetCore";

function tabLabel(t: EditorTab): string {
  return t.kind === "file"
    ? baseName(t.path)
    : `${baseName(t.left.path)} ↔ ${baseName(t.right.path)}`;
}

export function EditorTabStrip() {
  const { t } = useTranslation();
  const tabs = useEditorStore((s) => s.tabs);
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const setActiveTab = useEditorStore((s) => s.setActiveTab);
  const closeTab = useEditorStore((s) => s.closeTab);
  const [pendingClose, setPendingClose] = useState<string | null>(null);

  const drag = useTabDragSemantic();
  const reorderIndex = drag?.target?.kind === "reorder" ? drag.target.index : null;

  // Close immediately unless the tab has unsaved edits, in which case confirm.
  const requestClose = (id: string) => {
    const tab = tabs.find((t) => t.id === id);
    if (tab && tab.dirty) setPendingClose(id);
    else closeTab(id);
  };
  const pendingTab = pendingClose ? tabs.find((tab) => tab.id === pendingClose) : null;
  const pendingName = !pendingTab
    ? t("fileTransfer.editor.tabStrip.pendingNameFallback")
    : pendingTab.kind === "file"
      ? (pendingTab.path.split("/").pop() ?? pendingTab.path)
      : t("fileTransfer.editor.tabStrip.pendingNameDiffFallback");

  if (tabs.length === 0) return null;

  return (
    <>
      <PaneTabStrip
        activeKey={`${activeTabId}|${tabs.length}`}
        leading={(
          // "Files" stays pinned as a folder icon; only the tab list scrolls.
          <button
            className="shrink-0 flex items-center justify-center px-3 transition-colors"
            title={t("fileTransfer.editor.tabStrip.filesTab")}
            style={{ ...paneTabStyle(activeTabId === null), color: activeTabId === null ? "var(--t-accent)" : "var(--t-text-dim)" }}
            onClick={() => setActiveTab(null)}
          >
            <Icon icon="lucide:folder" width={15} />
          </button>
        )}
      >
        {tabs.map((tab, i) => {
          const name = tabLabel(tab);
          return (
            <Fragment key={tab.id}>
              {reorderIndex === i && <ReorderMark />}
              <PaneTab
                id={tab.id}
                active={activeTabId === tab.id}
                icon={tabIcon(tab)}
                label={name}
                title={tab.kind === "diff" ? t("fileTransfer.editor.tabStrip.diffTitle", { name }) : name}
                dot={tab.dirty ? "var(--t-accent-warn, #f59e0b)" : undefined}
                outlined={drag?.target?.kind === "diff" && drag.target.targetId === tab.id}
                onSelect={() => setActiveTab(tab.id)}
                onClose={() => requestClose(tab.id)}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  startTabDragGesture({ id: tab.id, label: name, canDiff: tab.kind === "file", startX: e.clientX, startY: e.clientY });
                }}
              />
            </Fragment>
          );
        })}
        {reorderIndex === tabs.length && <ReorderMark />}
      </PaneTabStrip>
      {pendingClose && (
        <ConfirmModal
          title={t("fileTransfer.editor.tabStrip.discardTitle")}
          message={t("fileTransfer.editor.tabStrip.discardMessage", { name: pendingName })}
          confirmLabel={t("fileTransfer.editor.tabStrip.discard")}
          onConfirm={() => { closeTab(pendingClose); setPendingClose(null); }}
          onCancel={() => setPendingClose(null)}
        />
      )}
    </>
  );
}

function ReorderMark() {
  return <div className="shrink-0 self-stretch" style={{ width: 2, background: "var(--t-accent)" }} />;
}
