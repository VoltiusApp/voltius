import { describe, it, expect, beforeEach } from "vitest";
import { activeTabOf, paneHasUnsavedEdits, useEditorStore } from "./editorStore";

const reset = () =>
  useEditorStore.setState({ tabs: [], activeTabId: null, paneActive: {} });

describe("editorStore", () => {
  beforeEach(reset);

  it("opens a doc and activates it", () => {
    const id = useEditorStore.getState().openDoc({
      sftpId: "s1", path: "/a.txt", hostLabel: "host", autoSave: false,
    });
    const s = useEditorStore.getState();
    expect(s.tabs).toHaveLength(1);
    expect(s.activeTabId).toBe(id);
  });

  it("dedupes by sftpId+path", () => {
    const a = useEditorStore.getState().openDoc({ sftpId: "s1", path: "/a", hostLabel: "h", autoSave: false });
    const b = useEditorStore.getState().openDoc({ sftpId: "s1", path: "/a", hostLabel: "h", autoSave: false });
    expect(a).toBe(b);
    expect(useEditorStore.getState().tabs).toHaveLength(1);
  });

  it("setDirty toggles the flag", () => {
    const id = useEditorStore.getState().openDoc({ sftpId: "s1", path: "/a", hostLabel: "h", autoSave: false });
    useEditorStore.getState().setDirty(id, true);
    const tab = useEditorStore.getState().tabs.find((t) => t.id === id);
    expect(tab && tab.kind === "file" && tab.dirty).toBe(true);
  });

  it("closeTab falls back active to Files when closing active", () => {
    const id = useEditorStore.getState().openDoc({ sftpId: "s1", path: "/a", hostLabel: "h", autoSave: false });
    useEditorStore.getState().closeTab(id);
    expect(useEditorStore.getState().tabs).toHaveLength(0);
    expect(useEditorStore.getState().activeTabId).toBeNull();
  });

  it("opens a local doc with null sftpId, distinct from a remote doc at same path", () => {
    const local = useEditorStore.getState().openDoc({ sftpId: null, path: "/a", hostLabel: "Local Machine", autoSave: false });
    const remote = useEditorStore.getState().openDoc({ sftpId: "s1", path: "/a", hostLabel: "h", autoSave: false });
    expect(local).not.toBe(remote);
    expect(useEditorStore.getState().tabs).toHaveLength(2);
  });

  it("dedupes local docs by null sftpId + path", () => {
    const a = useEditorStore.getState().openDoc({ sftpId: null, path: "/a", hostLabel: "Local Machine", autoSave: false });
    const b = useEditorStore.getState().openDoc({ sftpId: null, path: "/a", hostLabel: "Local Machine", autoSave: false });
    expect(a).toBe(b);
    expect(useEditorStore.getState().tabs).toHaveLength(1);
  });

  it("openDiff creates a diff tab that starts clean", () => {
    const id = useEditorStore.getState().openDiff(
      { sftpId: "s1", path: "/a", hostLabel: "h1" },
      { sftpId: "s2", path: "/b", hostLabel: "h2" },
    );
    const tab = useEditorStore.getState().tabs.find((t) => t.id === id);
    expect(tab?.kind).toBe("diff");
    expect(tab && tab.kind === "diff" && tab.dirty).toBe(false);
  });

  it("setDiffDirty toggles the diff dirty flag", () => {
    const id = useEditorStore.getState().openDiff(
      { sftpId: "s1", path: "/a", hostLabel: "h1" },
      { sftpId: "s2", path: "/b", hostLabel: "h2" },
    );
    useEditorStore.getState().setDiffDirty(id, true);
    const tab = useEditorStore.getState().tabs.find((t) => t.id === id);
    expect(tab && tab.kind === "diff" && tab.dirty).toBe(true);
  });

  it("openDiff dedupes an existing pair regardless of order", () => {
    const a = useEditorStore.getState().openDiff(
      { sftpId: null, path: "/a", hostLabel: "h" },
      { sftpId: "s1", path: "/b", hostLabel: "h" },
    );
    const b = useEditorStore.getState().openDiff(
      { sftpId: "s1", path: "/b", hostLabel: "h" },
      { sftpId: null, path: "/a", hostLabel: "h" },
    );
    expect(b).toBe(a);
    expect(useEditorStore.getState().tabs.filter((t) => t.kind === "diff")).toHaveLength(1);
    expect(useEditorStore.getState().activeTabId).toBe(a);
  });

  it("moveTab reorders tabs without changing the active tab", () => {
    const a = useEditorStore.getState().openDoc({ sftpId: null, path: "/a", hostLabel: "h", autoSave: false });
    const b = useEditorStore.getState().openDoc({ sftpId: null, path: "/b", hostLabel: "h", autoSave: false });
    const c = useEditorStore.getState().openDoc({ sftpId: null, path: "/c", hostLabel: "h", autoSave: false });
    useEditorStore.getState().setActiveTab(b);
    useEditorStore.getState().moveTab(a, 3); // move A to after C
    expect(useEditorStore.getState().tabs.map((t) => t.id)).toEqual([b, c, a]);
    expect(useEditorStore.getState().activeTabId).toBe(b);
  });

  describe("editor panes", () => {
    const open = (path: string, pane?: string) =>
      useEditorStore.getState().openDoc({ sftpId: "s1", path, hostLabel: "h", autoSave: false, pane });

    it("keeps a pane's tabs and active tab apart from the SFTP page's", () => {
      const page = open("/a");
      const inPane = open("/a", "p1");
      expect(inPane).not.toBe(page);
      const s = useEditorStore.getState();
      expect(s.activeTabId).toBe(page);
      expect(activeTabOf(s, "p1")).toBe(inPane);
      expect(open("/a", "p1")).toBe(inPane);
    });

    it("shows the neighbouring tab when the active one in a pane closes", () => {
      const a = open("/a", "p1");
      const b = open("/b", "p1");
      const c = open("/c", "p1");
      useEditorStore.getState().setPaneTab("p1", b);
      useEditorStore.getState().closeTab(b);
      expect(activeTabOf(useEditorStore.getState(), "p1")).toBe(c);
      useEditorStore.getState().closeTab(c);
      expect(activeTabOf(useEditorStore.getState(), "p1")).toBe(a);
      useEditorStore.getState().closeTab(a);
      expect(activeTabOf(useEditorStore.getState(), "p1")).toBeNull();
    });

    it("closing a pane drops only its tabs", () => {
      const page = open("/a");
      open("/a", "p1");
      open("/b", "p2");
      useEditorStore.getState().closePane("p1");
      const s = useEditorStore.getState();
      expect(s.tabs.map((t) => t.pane ?? null)).toEqual([null, "p2"]);
      expect(s.paneActive.p1).toBeUndefined();
      expect(s.activeTabId).toBe(page);
    });

    it("sees unsaved edits only in that pane", () => {
      const id = open("/a", "p1");
      open("/b", "p2");
      useEditorStore.getState().setDirty(id, true);
      expect(paneHasUnsavedEdits("p1")).toBe(true);
      expect(paneHasUnsavedEdits("p2")).toBe(false);
    });
  });
});
