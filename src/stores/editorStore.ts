import { create, createStore, type StateCreator } from "zustand";
import { useShallow } from "zustand/shallow";
import { openWindowScopes, scopedStore } from "./workspaceWindowScope";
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
  pane?: string;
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
  pane?: string;
}
export type EditorTab = EditorDoc | DiffDoc;

interface EditorState {
  tabs: EditorTab[];
  /** The SFTP page's tab; null shows its file browser. */
  activeTabId: string | null;
  /** Per editor pane, keyed by the pane's session id. */
  paneActive: Record<string, string>;
  openDoc(args: { sftpId: string | null; path: string; hostLabel: string; autoSave: boolean; readOnly?: boolean; pane?: string }): string;
  openDiff(left: DiffSide, right: DiffSide): string;
  closeTab(id: string): void;
  closePane(pane: string): void;
  setActiveTab(id: string | null): void;
  setPaneTab(pane: string, id: string): void;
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

export const activeTabOf = (s: Pick<EditorState, "activeTabId" | "paneActive">, pane?: string): string | null =>
  pane === undefined ? s.activeTabId : s.paneActive[pane] ?? null;

const activate = (s: EditorState, tab: Pick<EditorTab, "id" | "pane">): Partial<EditorState> =>
  tab.pane === undefined ? { activeTabId: tab.id } : { paneActive: { ...s.paneActive, [tab.pane]: tab.id } };

function withoutActive(paneActive: Record<string, string>, pane: string): Record<string, string> {
  const { [pane]: _gone, ...rest } = paneActive;
  return rest;
}

const createEditorState: StateCreator<EditorState> = (set, get) => ({
  tabs: [],
  activeTabId: null,
  paneActive: {},
  openDoc: ({ sftpId, path, hostLabel, autoSave, readOnly, pane }) => {
    const existing = get().tabs.find(
      (t) => t.kind === "file" && t.sftpId === sftpId && t.path === path && t.pane === pane,
    );
    if (existing) {
      set((s) => ({ ...activate(s, existing), tabs: patchFileTab(s.tabs, existing.id, { readOnly }) }));
      return existing.id;
    }
    const id = crypto.randomUUID();
    const doc: EditorDoc = { id, kind: "file", sftpId, path, hostLabel, dirty: false, autoSave, readOnly, ...(pane === undefined ? {} : { pane }) };
    set((s) => ({ tabs: [...s.tabs, doc], ...activate(s, doc) }));
    return id;
  },
  openDiff: (left, right) => {
    const existing = get().tabs.find(
      (t) => t.kind === "diff" && t.pane === undefined && samePairUnordered(t.left, t.right, left, right),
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
    set((s) => {
      const closing = s.tabs.find((t) => t.id === id);
      const tabs = s.tabs.filter((t) => t.id !== id);
      if (closing?.pane === undefined) return { tabs, activeTabId: s.activeTabId === id ? null : s.activeTabId };
      if (s.paneActive[closing.pane] !== id) return { tabs };
      const at = s.tabs.filter((t) => t.pane === closing.pane).indexOf(closing);
      const rest = tabs.filter((t) => t.pane === closing.pane);
      const next = rest[Math.min(at, rest.length - 1)];
      return { tabs, paneActive: next ? { ...s.paneActive, [closing.pane]: next.id } : withoutActive(s.paneActive, closing.pane) };
    }),
  closePane: (pane) =>
    set((s) => (s.tabs.some((t) => t.pane === pane) || pane in s.paneActive
      ? { tabs: s.tabs.filter((t) => t.pane !== pane), paneActive: withoutActive(s.paneActive, pane) }
      : s)),
  setActiveTab: (id) => set({ activeTabId: id }),
  setPaneTab: (pane, id) => set((s) => ({ paneActive: { ...s.paneActive, [pane]: id } })),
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

const everyWindow = () => [null, ...openWindowScopes()].map((scope) => useEditorStore.forWindow(scope).getState());

/** Drops a closed pane's tabs in whichever window opened them. */
export function closePaneTabs(pane: string): void {
  for (const store of everyWindow()) store.closePane(pane);
}

export const paneHasUnsavedEdits = (pane: string): boolean =>
  everyWindow().some((store) => store.tabs.some((t) => t.pane === pane && t.dirty));

/** The tabs of one editor pane, or of the SFTP page when `pane` is undefined. */
export const usePaneTabs = (pane?: string) => useEditorStore(useShallow((s) => s.tabs.filter((t) => t.pane === pane)));
export const usePaneActiveTab = (pane?: string) => useEditorStore((s) => activeTabOf(s, pane));
