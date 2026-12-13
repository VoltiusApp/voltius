import { Fragment, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useEditorStore, usePaneActiveTab, usePaneTabs, type EditorTab } from "@/stores/editorStore";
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

/** Without `pane`, the SFTP page's strip: a pinned Files button, and tabs that drag to reorder or diff. */
export function EditorTabStrip({ pane }: { pane?: string } = {}) {
  const { t } = useTranslation();
  const tabs = usePaneTabs(pane);
  const allTabs = useEditorStore((s) => s.tabs);
  const activeTabId = usePaneActiveTab(pane);
  const setActiveTab = useEditorStore((s) => s.setActiveTab);
  const setPaneTab = useEditorStore((s) => s.setPaneTab);
  const select = (id: string) => (pane === undefined ? setActiveTab(id) : setPaneTab(pane, id));
  const closeTab = useEditorStore((s) => s.closeTab);
  const [pendingClose, setPendingClose] = useState<string | null>(null);

  const drag = useTabDragSemantic();
  const reorderIndex = pane === undefined && drag?.target?.kind === "reorder" ? drag.target.index : null;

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
        leading={pane === undefined && (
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
        {tabs.map((tab) => {
          const name = tabLabel(tab);
          return (
            <Fragment key={tab.id}>
              {reorderIndex === allTabs.indexOf(tab) && <ReorderMark />}
              <PaneTab
                id={tab.id}
                active={activeTabId === tab.id}
                icon={tabIcon(tab)}
                label={name}
                title={tab.kind === "diff" ? t("fileTransfer.editor.tabStrip.diffTitle", { name }) : name}
                dot={tab.dirty ? "var(--t-status-warning)" : undefined}
                outlined={drag?.target?.kind === "diff" && drag.target.targetId === tab.id}
                onSelect={() => select(tab.id)}
                onClose={() => requestClose(tab.id)}
                onPointerDown={pane === undefined ? (e) => {
                  if (e.button !== 0) return;
                  startTabDragGesture({ id: tab.id, label: name, canDiff: tab.kind === "file", startX: e.clientX, startY: e.clientY });
                } : undefined}
              />
            </Fragment>
          );
        })}
        {reorderIndex !== null && reorderIndex === allTabs.indexOf(tabs[tabs.length - 1]) + 1 && <ReorderMark />}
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
