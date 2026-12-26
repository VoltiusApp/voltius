import { usePaneActiveTab, usePaneTabs } from "@/stores/editorStore";
import { lazyNamed } from "@/utils/lazyNamed";

const EditorTab = lazyNamed(() => import("./EditorTab"), "EditorTab");
const DiffTab = lazyNamed(() => import("./DiffTab"), "DiffTab");

/** Every open tab stays mounted and only the active one shows, so unsaved edits and scroll survive switching. */
export function EditorTabBodies({ pane }: { pane?: string }) {
  const tabs = usePaneTabs(pane);
  const activeTabId = usePaneActiveTab(pane);
  return (
    <>
      {tabs.map((tab) => (
        <div key={tab.id} className="flex-1 min-h-0 overflow-hidden" style={{ display: tab.id === activeTabId ? undefined : "none" }}>
          {tab.kind === "file" ? <EditorTab doc={tab} /> : <DiffTab doc={tab} />}
        </div>
      ))}
    </>
  );
}
