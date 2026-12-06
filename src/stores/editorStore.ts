import { create, createStore, type StateCreator } from "zustand";
import { scopedStore } from "./workspaceWindowScope";
import { moveItem, samePairUnordered } from "@/components/filetransfer/editor/tabDragCore";

export interface EditorDoc {
  id: string;
  kind: "file";
  sftpId: string | null;
  path: string;
  hostLabel: string;
  dirty: boolean;
  autoSave: boolean;
  image?: boolean;
  readOnly?: boolean;
}
export interface DiffSide {
  sftpId: string | null;
  path: string;
  hostLabel: string;
}
export interface DiffDoc {
  id: string;
  kind: "diff";
  left: DiffSide;
  right: DiffSide;
  dirty: boolean;
}
export type EditorTab = EditorDoc | DiffDoc;

interface EditorState {
  tabs: EditorTab[];
  activeTabId: string | null;
  openDoc(args: { sftpId: string | null; path: string; hostLabel: string; autoSave: boolean; readOnly?: boolean }): string;
  openDiff(left: DiffSide, right: DiffSide): string;
  closeTab(id: string): void;
  setActiveTab(id: string | null): void;
  moveTab(id: string, toIndex: number): void;
  setDirty(id: string, dirty: boolean): void;
  setDiffDirty(id: string, dirty: boolean): void;
  setDocAutoSave(id: string, autoSave: boolean): void;
  markDocImage(id: string): void;
  setSftpReadOnly(sftpId: string, readOnly: boolean): void;
}

function patchFileTabs(tabs: EditorTab[], match: (t: EditorDoc) => boolean, patch: Partial<EditorDoc>): EditorTab[] {
  return tabs.map((t) => (t.kind === "file" && match(t) ? { ...t, ...patch } : t));
}

const patchFileTab = (tabs: EditorTab[], id: string, patch: Partial<EditorDoc>) => patchFileTabs(tabs, (t) => t.id === id, patch);

const createEditorState: StateCreator<EditorState> = (set, get) => ({
  tabs: [],
  activeTabId: null,
  openDoc: ({ sftpId, path, hostLabel, autoSave, readOnly }) => {
    const existing = get().tabs.find(
      (t) => t.kind === "file" && t.sftpId === sftpId && t.path === path,
    );
    if (existing) {
      set((s) => ({ activeTabId: existing.id, tabs: patchFileTab(s.tabs, existing.id, { readOnly }) }));
      return existing.id;
    }
    const id = crypto.randomUUID();
    const doc: EditorDoc = { id, kind: "file", sftpId, path, hostLabel, dirty: false, autoSave, readOnly };
    set((s) => ({ tabs: [...s.tabs, doc], activeTabId: id }));
    return id;
  },
  openDiff: (left, right) => {
    const existing = get().tabs.find(
      (t) => t.kind === "diff" && samePairUnordered(t.left, t.right, left, right),
    );
    if (existing) {
      set({ activeTabId: existing.id });
      return existing.id;
    }
    const id = crypto.randomUUID();
    const diff: DiffDoc = { id, kind: "diff", left, right, dirty: false };
    set((s) => ({ tabs: [...s.tabs, diff], activeTabId: id }));
    return id;
  },
  closeTab: (id) =>
    set((s) => ({
      tabs: s.tabs.filter((t) => t.id !== id),
      activeTabId: s.activeTabId === id ? null : s.activeTabId,
    })),
  setActiveTab: (id) => set({ activeTabId: id }),
  moveTab: (id, toIndex) =>
    set((s) => {
      const from = s.tabs.findIndex((t) => t.id === id);
      if (from < 0) return s;
      return { tabs: moveItem(s.tabs, from, toIndex) };
    }),
  setDirty: (id, dirty) => set((s) => ({ tabs: patchFileTab(s.tabs, id, { dirty }) })),
  setDiffDirty: (id, dirty) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id && t.kind === "diff" ? { ...t, dirty } : t)),
    })),
  setDocAutoSave: (id, autoSave) => set((s) => ({ tabs: patchFileTab(s.tabs, id, { autoSave }) })),
  markDocImage: (id) => set((s) => ({ tabs: patchFileTab(s.tabs, id, { image: true }) })),
  setSftpReadOnly: (sftpId, readOnly) =>
    set((s) => ({ tabs: patchFileTabs(s.tabs, (t) => t.sftpId === sftpId, { readOnly }) })),
});
const mainEditorStore = create(createEditorState);
export const useEditorStore = scopedStore<EditorState, typeof mainEditorStore>(mainEditorStore, () => createStore(createEditorState));
