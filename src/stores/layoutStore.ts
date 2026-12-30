import { create, createStore, type StateCreator } from "zustand";
import { scopedStore, windowScope } from "./workspaceWindowScope";
import { ownerOfSession } from "./terminalWindowStore";
import { gatherGroups, mergeTitlebarItems, placeTitlebarBlock, placeTitlebarItem, replaceKey } from "@/utils/titlebarOrder";
import { normalizeTabTitle } from "@/utils/sessionLabel";

export type SplitDirection = "h" | "v";
export type SplitPosition = "left" | "right" | "top" | "bottom";

export type PaneNode = LeafNode | SplitNode;

export interface LeafNode {
  type: "leaf";
  id: string;
  sessionId: string;
}

export interface SplitNode {
  type: "split";
  id: string;
  direction: SplitDirection;
  ratio: number;
  first: PaneNode;
  second: PaneNode;
}

export interface SplitTab {
  id: string;
  /** User-given tab name. Unset keeps deriving the label from the active pane. */
  name?: string;
  root: PaneNode;
  activePaneId: string | null;
  maximizedPaneId: string | null;
  broadcastActive: boolean;
}

interface LayoutStore {
  root: PaneNode | null;
  activePaneId: string | null;
  maximizedPaneId: string | null;
  broadcastActive: boolean;
  splitTabActive: boolean;
  splitTabs: SplitTab[];
  activeSplitTabId: string | null;
  titlebarOrder: string[];
  pinnedKeys: string[];

  setPinned(key: string, pinned: boolean): void;
  openSplitTab(sessionId?: string): void;
  setSplitTabActive(active: boolean): void;
  activateSplitTab(tabId: string): void;
  closeSplitTab(tabId: string): void;
  /** Name a split tab. A blank name clears it, so the label derives again. */
  renameSplitTab(tabId: string, name: string | null): void;
  syncTitlebarOrder(visibleKeys: string[], groupOf?: (key: string) => string | undefined): void;
  placeTitlebarItem(itemKey: string, targetKey: string | null, placement: "before" | "after"): void;
  reorderTitlebarItem(sourceKeys: string | string[], targetKey: string | null, placement: "before" | "after"): void;
  createSplitTab(targetSessionId: string, incomingSessionId: string, position: SplitPosition): void;
  splitPane(targetPaneId: string, sessionId: string, position: SplitPosition): void;
  movePane(sourcePaneId: string, targetPaneId: string, position: SplitPosition): void;
  detachPane(paneId: string): string | null;
  removeSession(sessionId: string): void;
  /** Move one session's references (pane leaves and pinned/ordered keys) to a new id. */
  rekeySession(oldSessionId: string, newSessionId: string): void;
  setRatio(splitNodeId: string, ratio: number): void;
  setActivePane(paneId: string): void;
  setMaximized(paneId: string | null): void;
  toggleBroadcast(): void;
  openSessions(sessionIds: string[]): void;
  hydrate(saved: {
    splitTabs: SplitTab[];
    activeSplitTabId: string | null;
    splitTabActive: boolean;
    titlebarOrder: string[];
    pinnedKeys?: string[];
  }): void;
}

function handOverSplitKey(keys: { titlebarOrder: string[]; pinnedKeys: string[] }, splitKey: string, survivorKey: string | null) {
  const move = (list: string[]) => (survivorKey ? replaceKey(list, splitKey, survivorKey) : list.filter((key) => key !== splitKey));
  return { titlebarOrder: move(keys.titlebarOrder), pinnedKeys: move(keys.pinnedKeys) };
}

const withoutSessionKeys = (keys: string[], sessionIds: string[]) =>
  keys.filter((key) => !sessionIds.some((id) => key === `session:${id}`));

const clampRatio = (ratio: number) => Math.max(0.1, Math.min(0.9, ratio));

const newPaneId = () => `pane-${crypto.randomUUID()}`;
const newSplitId = () => `split-${crypto.randomUUID()}`;
const newSplitTabId = () => `split-tab-${crypto.randomUUID()}`;

export function getPaneLeaves(root: PaneNode | null): LeafNode[] {
  if (!root) return [];
  if (root.type === "leaf") return [root];
  return [...getPaneLeaves(root.first), ...getPaneLeaves(root.second)];
}

export function windowSplitTabs(tabs: SplitTab[], sessions: { id: string }[]) {
  const ids = new Set(sessions.map((s) => s.id));
  return tabs.filter((tab) => getPaneSessionIds(tab.root).some((id) => ids.has(id)));
}

export function getPaneSessionIds(root: PaneNode | null): string[] {
  return getPaneLeaves(root).map((leaf) => leaf.sessionId);
}

/**
 * True when typed input in this session's tab is fanned out to every pane of
 * the active split tab. The single source of truth for that condition: it both
 * drives the fan-out (routeInputBytes in useTerminal) and blocks terminal
 * sharing (the sharing domain), and those two must never disagree — a session
 * shared while broadcast is on would send the user's keystrokes to remote
 * participants.
 */
export function broadcastActiveForSession(sessionId: string): boolean {
  return activeSplitForSession(sessionId)?.broadcastActive === true;
}

const layoutOfSession = (sessionId: string) => {
  const owner = ownerOfSession(sessionId);
  return useLayoutStore.forWindow(owner ? windowScope(owner.id) : null).getState();
};

/** Also true while that split is in the background: bringing it forward turns the fan-out on. */
export function inBroadcastSplit(sessionId: string): boolean {
  return layoutOfSession(sessionId).splitTabs.some((tab) => tab.broadcastActive && !!findLeafBySession(tab.root, sessionId));
}

export function activeSplitForSession(sessionId: string) {
  const layout = layoutOfSession(sessionId);
  return layout.splitTabActive && findLeafBySession(layout.root, sessionId) ? layout : undefined;
}

export function findLeaf(root: PaneNode | null, paneId: string | null): LeafNode | null {
  if (!root || !paneId) return null;
  if (root.type === "leaf") return root.id === paneId ? root : null;
  return findLeaf(root.first, paneId) ?? findLeaf(root.second, paneId);
}

export function findLeafBySession(root: PaneNode | null, sessionId: string): LeafNode | null {
  if (!root) return null;
  if (root.type === "leaf") return root.sessionId === sessionId ? root : null;
  return findLeafBySession(root.first, sessionId) ?? findLeafBySession(root.second, sessionId);
}

export function findSessionPane(splitTabs: SplitTab[], sessionId: string): { tabId: string; paneId: string } | null {
  for (const tab of splitTabs) {
    const leaf = findLeafBySession(tab.root, sessionId);
    if (leaf) return { tabId: tab.id, paneId: leaf.id };
  }
  return null;
}

export function firstLeaf(root: PaneNode | null): LeafNode | null {
  if (!root) return null;
  return root.type === "leaf" ? root : firstLeaf(root.first);
}

export function containsPane(root: PaneNode | null, paneId: string | null): boolean {
  if (!root || !paneId) return false;
  if (root.type === "leaf") return root.id === paneId;
  return containsPane(root.first, paneId) || containsPane(root.second, paneId);
}

function replaceLeaf(root: PaneNode, targetPaneId: string, replacement: PaneNode): PaneNode {
  if (root.type === "leaf") return root.id === targetPaneId ? replacement : root;
  return {
    ...root,
    first: replaceLeaf(root.first, targetPaneId, replacement),
    second: replaceLeaf(root.second, targetPaneId, replacement),
  };
}

/** Where a split places the incoming leaf: which axis, and which side. */
export function splitGeometry(position: SplitPosition): {
  direction: SplitDirection;
  incomingFirst: boolean;
} {
  return {
    direction: position === "left" || position === "right" ? "h" : "v",
    incomingFirst: position === "left" || position === "top",
  };
}

function splitLeaf(target: LeafNode, leaf: LeafNode, position: SplitPosition): SplitNode {
  const { direction, incomingFirst } = splitGeometry(position);
  return {
    type: "split",
    id: newSplitId(),
    direction,
    ratio: 0.5,
    first: incomingFirst ? leaf : target,
    second: incomingFirst ? target : leaf,
  };
}

function buildBalancedTree(leaves: LeafNode[]): PaneNode | null {
  if (leaves.length === 0) return null;
  if (leaves.length === 1) return leaves[0];

  const mid = Math.ceil(leaves.length / 2);
  const first = buildBalancedTree(leaves.slice(0, mid));
  const second = buildBalancedTree(leaves.slice(mid));
  if (!first || !second) return first ?? second;

  return {
    type: "split",
    id: newSplitId(),
    direction: leaves.length <= 2 ? "h" : "v",
    ratio: 0.5,
    first,
    second,
  };
}

function removeLeaf(root: PaneNode, paneId: string): { root: PaneNode | null; removed: LeafNode | null } {
  if (root.type === "leaf") {
    return root.id === paneId ? { root: null, removed: root } : { root, removed: null };
  }

  const first = removeLeaf(root.first, paneId);
  if (first.removed) {
    return { root: first.root ? { ...root, first: first.root } : root.second, removed: first.removed };
  }

  const second = removeLeaf(root.second, paneId);
  if (second.removed) {
    return { root: second.root ? { ...root, second: second.root } : root.first, removed: second.removed };
  }

  return { root, removed: null };
}

function removeSessionFromTree(root: PaneNode, sessionId: string): PaneNode | null {
  if (root.type === "leaf") return root.sessionId === sessionId ? null : root;
  const first = removeSessionFromTree(root.first, sessionId);
  const second = removeSessionFromTree(root.second, sessionId);
  if (!first && !second) return null;
  if (!first) return second;
  if (!second) return first;
  return { ...root, first, second };
}

function rekeyTree(root: PaneNode, oldSessionId: string, newSessionId: string): PaneNode {
  if (root.type === "leaf") {
    return root.sessionId === oldSessionId ? { ...root, sessionId: newSessionId } : root;
  }
  return { ...root, first: rekeyTree(root.first, oldSessionId, newSessionId), second: rekeyTree(root.second, oldSessionId, newSessionId) };
}

function withoutSession(tab: SplitTab, sessionId: string): SplitTab | null {
  const root = removeSessionFromTree(tab.root, sessionId);
  if (!root || root.type === "leaf") return null;
  const nextActive = findLeaf(root, tab.activePaneId) ?? firstLeaf(root);
  const maximizedLeaf = findLeaf(root, tab.maximizedPaneId);
  return { ...tab, root, activePaneId: nextActive?.id ?? null, maximizedPaneId: maximizedLeaf?.id ?? null };
}

function updateRatio(root: PaneNode, splitNodeId: string, ratio: number): PaneNode {
  if (root.type === "leaf") return root;
  if (root.id === splitNodeId) return { ...root, ratio: clampRatio(ratio) };
  return {
    ...root,
    first: updateRatio(root.first, splitNodeId, ratio),
    second: updateRatio(root.second, splitNodeId, ratio),
  };
}

function fieldsFromTab(tab: SplitTab | null) {
  return {
    root: tab?.root ?? null,
    activePaneId: tab?.activePaneId ?? null,
    maximizedPaneId: tab?.maximizedPaneId ?? null,
    broadcastActive: tab?.broadcastActive ?? false,
    activeSplitTabId: tab?.id ?? null,
    splitTabActive: tab !== null,
  };
}

function updateActiveSplitTab(state: LayoutStore, updates: Partial<Omit<SplitTab, "id">>) {
  if (!state.activeSplitTabId) return {};
  return {
    splitTabs: state.splitTabs.map((tab) => tab.id === state.activeSplitTabId ? { ...tab, ...updates } : tab),
  };
}

function createSplitTabState(root: PaneNode, activePaneId: string | null, broadcastActive = false): SplitTab {
  return {
    id: newSplitTabId(),
    root,
    activePaneId,
    maximizedPaneId: null,
    broadcastActive,
  };
}

const createLayoutState: StateCreator<LayoutStore> = (set) => ({
  root: null,
  activePaneId: null,
  maximizedPaneId: null,
  broadcastActive: false,
  splitTabActive: false,
  splitTabs: [],
  activeSplitTabId: null,
  titlebarOrder: [],
  pinnedKeys: [],

  setPinned: (key, pinned) => set((state) => {
    const without = state.pinnedKeys.filter((candidate) => candidate !== key);
    return { pinnedKeys: pinned ? [...without, key] : without };
  }),

  openSplitTab: (sessionId) => {
    set((state) => {
      if (!sessionId) return { splitTabActive: true };
      const existing = findLeafBySession(state.root, sessionId);
      if (existing) {
        return { ...updateActiveSplitTab(state, { activePaneId: existing.id }), activePaneId: existing.id, splitTabActive: true };
      }
      if (!state.root) {
        const leaf: LeafNode = { type: "leaf", id: newPaneId(), sessionId };
        const tab = createSplitTabState(leaf, leaf.id);
        return { splitTabs: [...state.splitTabs, tab], ...fieldsFromTab(tab) };
      }
      const target = findLeaf(state.root, state.activePaneId) ?? firstLeaf(state.root);
      if (!target) return { splitTabActive: true };
      const leaf: LeafNode = { type: "leaf", id: newPaneId(), sessionId };
      const root = replaceLeaf(state.root, target.id, splitLeaf(target, leaf, "right"));
      return {
        ...updateActiveSplitTab(state, { root, activePaneId: leaf.id, maximizedPaneId: null }),
        root,
        activePaneId: leaf.id,
        maximizedPaneId: null,
        splitTabActive: true,
      };
    });
  },

  renameSplitTab: (tabId, name) =>
    set((state) => ({
      splitTabs: state.splitTabs.map((tab) =>
        tab.id === tabId ? { ...tab, name: normalizeTabTitle(name) } : tab,
      ),
    })),

  setSplitTabActive: (active) => set({ splitTabActive: active }),

  activateSplitTab: (tabId) => {
    set((state) => {
      const tab = state.splitTabs.find((candidate) => candidate.id === tabId);
      if (!tab) return {};
      return fieldsFromTab(tab);
    });
  },

  closeSplitTab: (tabId) => {
    set((state) => {
      const splitTabs = state.splitTabs.filter((tab) => tab.id !== tabId);
      const pinnedKeys = state.pinnedKeys.filter((key) => key !== `split:${tabId}`);
      if (state.activeSplitTabId !== tabId) return { splitTabs, pinnedKeys };
      const nextTab = splitTabs[splitTabs.length - 1] ?? null;
      return { splitTabs, pinnedKeys, titlebarOrder: state.titlebarOrder.filter((key) => key !== `split:${tabId}`), ...fieldsFromTab(nextTab) };
    });
  },

  placeTitlebarItem: (itemKey, targetKey, placement) => set((state) => ({
    titlebarOrder: placeTitlebarItem(state.titlebarOrder, itemKey, targetKey, placement),
  })),

  syncTitlebarOrder: (visibleKeys, groupOf) => set((state) => {
    const merged = mergeTitlebarItems(state.titlebarOrder, visibleKeys);
    const titlebarOrder = groupOf ? gatherGroups(merged, groupOf) : merged;
    if (titlebarOrder.length === state.titlebarOrder.length && titlebarOrder.every((key, index) => key === state.titlebarOrder[index])) return {};
    return { titlebarOrder };
  }),

  reorderTitlebarItem: (sourceKeys, targetKey, placement) => set((state) => {
    const keys = Array.isArray(sourceKeys) ? sourceKeys : [sourceKeys];
    if (targetKey !== null && keys.includes(targetKey)) return {};
    return { titlebarOrder: placeTitlebarBlock(state.titlebarOrder, keys, targetKey, placement) };
  }),

  createSplitTab: (targetSessionId, incomingSessionId, position) => {
    set((state) => {
      if (targetSessionId === incomingSessionId) return {};
      if (findSessionPane(state.splitTabs, targetSessionId) || findSessionPane(state.splitTabs, incomingSessionId)) return {};
      const target: LeafNode = { type: "leaf", id: newPaneId(), sessionId: targetSessionId };
      const incoming: LeafNode = { type: "leaf", id: newPaneId(), sessionId: incomingSessionId };
      const root = splitLeaf(target, incoming, position);
      const tab = createSplitTabState(root, incoming.id, state.broadcastActive);
      const targetPinned = state.pinnedKeys.includes(`session:${targetSessionId}`);
      const pinnedKeys = withoutSessionKeys(state.pinnedKeys, [targetSessionId, incomingSessionId]);
      return { splitTabs: [...state.splitTabs, tab], pinnedKeys: targetPinned ? [...pinnedKeys, `split:${tab.id}`] : pinnedKeys, ...fieldsFromTab(tab) };
    });
  },

  splitPane: (targetPaneId, sessionId, position) => {
    set((state) => {
      const existing = findLeafBySession(state.root, sessionId);
      if (existing) return { ...updateActiveSplitTab(state, { activePaneId: existing.id }), activePaneId: existing.id, splitTabActive: true };
      if (findSessionPane(state.splitTabs, sessionId)) return {};
      if (!state.root) {
        const leaf: LeafNode = { type: "leaf", id: newPaneId(), sessionId };
        const tab = createSplitTabState(leaf, leaf.id);
        return { splitTabs: [...state.splitTabs, tab], ...fieldsFromTab(tab) };
      }
      const target = findLeaf(state.root, targetPaneId);
      if (!target) return {};
      const leaf: LeafNode = { type: "leaf", id: newPaneId(), sessionId };
      const root = replaceLeaf(state.root, targetPaneId, splitLeaf(target, leaf, position));
      return {
        ...updateActiveSplitTab(state, { root, activePaneId: leaf.id, maximizedPaneId: null }),
        root,
        activePaneId: leaf.id,
        maximizedPaneId: null,
        splitTabActive: true,
        pinnedKeys: withoutSessionKeys(state.pinnedKeys, [sessionId]),
      };
    });
  },

  movePane: (sourcePaneId, targetPaneId, position) => {
    set((state) => {
      if (!state.root || sourcePaneId === targetPaneId) return {};
      const { root: withoutSource, removed } = removeLeaf(state.root, sourcePaneId);
      if (!removed || !withoutSource) return {};
      const target = findLeaf(withoutSource, targetPaneId);
      if (!target) return { ...updateActiveSplitTab(state, { root: withoutSource }), root: withoutSource };
      const root = replaceLeaf(withoutSource, targetPaneId, splitLeaf(target, removed, position));
      return {
        ...updateActiveSplitTab(state, { root, activePaneId: removed.id, maximizedPaneId: null }),
        root,
        activePaneId: removed.id,
        maximizedPaneId: null,
        splitTabActive: true,
      };
    });
  },

  detachPane: (paneId) => {
    let detachedSessionId: string | null = null;

    set((state) => {
      if (!state.root) return {};

      const removedLeaf = findLeaf(state.root, paneId);
      if (!removedLeaf) return {};
      detachedSessionId = removedLeaf.sessionId;

      const { root } = removeLeaf(state.root, paneId);
      if (!root || root.type === "leaf") {
        const splitTabs = state.splitTabs.filter((tab) => tab.id !== state.activeSplitTabId);
        const nextTab = splitTabs[splitTabs.length - 1] ?? null;
        return {
          splitTabs,
          ...handOverSplitKey(state, `split:${state.activeSplitTabId}`, root ? `session:${root.sessionId}` : null),
          ...fieldsFromTab(nextTab),
        };
      }

      const nextActive = findLeaf(root, state.activePaneId) ?? firstLeaf(root);
      return {
        ...updateActiveSplitTab(state, {
          root,
          activePaneId: nextActive?.id ?? null,
          maximizedPaneId: state.maximizedPaneId === paneId ? null : state.maximizedPaneId,
          broadcastActive: root ? state.broadcastActive : false,
        }),
        root,
        activePaneId: nextActive?.id ?? null,
        maximizedPaneId: state.maximizedPaneId === paneId ? null : state.maximizedPaneId,
        broadcastActive: root ? state.broadcastActive : false,
        splitTabActive: root ? state.splitTabActive : false,
      };
    });

    return detachedSessionId;
  },

  rekeySession: (oldSessionId, newSessionId) => {
    if (oldSessionId === newSessionId) return;
    set((state) => {
      const splitTabs = state.splitTabs.map((tab) => {
        const root = rekeyTree(tab.root, oldSessionId, newSessionId);
        return root === tab.root ? tab : { ...tab, root };
      });
      const activeTab = splitTabs.find((tab) => tab.id === state.activeSplitTabId) ?? null;
      return {
        splitTabs,
        titlebarOrder: replaceKey(state.titlebarOrder, `session:${oldSessionId}`, `session:${newSessionId}`),
        pinnedKeys: replaceKey(state.pinnedKeys, `session:${oldSessionId}`, `session:${newSessionId}`),
        ...fieldsFromTab(activeTab),
      };
    });
  },

  removeSession: (sessionId) => {
    set((state) => {
      let keys = {
        titlebarOrder: state.titlebarOrder.filter((key) => key !== `session:${sessionId}`),
        pinnedKeys: withoutSessionKeys(state.pinnedKeys, [sessionId]),
      };
      const splitTabs = state.splitTabs.flatMap((tab): SplitTab[] => {
        const next = withoutSession(tab, sessionId);
        if (next) return [next];
        const paneIds = getPaneSessionIds(tab.root);
        const survivor = paneIds.find((id) => id !== sessionId);
        if (survivor && paneIds.includes(sessionId)) keys = handOverSplitKey(keys, `split:${tab.id}`, `session:${survivor}`);
        return [];
      });
      const activeTab = splitTabs.find((tab) => tab.id === state.activeSplitTabId) ?? splitTabs[splitTabs.length - 1] ?? null;
      return { splitTabs, ...keys, ...fieldsFromTab(activeTab), splitTabActive: state.splitTabActive && !!activeTab };
    });
  },

  setRatio: (splitNodeId, ratio) => {
    set((state) => {
      const root = state.root ? updateRatio(state.root, splitNodeId, ratio) : null;
      return { ...updateActiveSplitTab(state, root ? { root } : {}), root };
    });
  },

  setActivePane: (paneId) => set((state) => ({
    ...updateActiveSplitTab(state, { activePaneId: paneId }),
    activePaneId: paneId,
    splitTabActive: true,
  })),

  setMaximized: (paneId) => set((state) => ({
    ...updateActiveSplitTab(state, { maximizedPaneId: paneId }),
    maximizedPaneId: paneId,
  })),

  toggleBroadcast: () => set((state) => {
    const broadcastActive = !state.broadcastActive;
    return { ...updateActiveSplitTab(state, { broadcastActive }), broadcastActive };
  }),

  openSessions: (sessionIds) => {
    const uniqueIds = [...new Set(sessionIds)].filter(Boolean);
    set((state) => {
      const freshIds = uniqueIds.filter((id) => !findSessionPane(state.splitTabs, id));
      if (freshIds.length < Math.min(2, uniqueIds.length)) {
        const existing = uniqueIds.map((id) => findSessionPane(state.splitTabs, id)).find((pane) => pane !== null);
        const tab = existing ? state.splitTabs.find((candidate) => candidate.id === existing.tabId) : undefined;
        if (!existing || !tab) return {};
        const focused = { ...tab, activePaneId: existing.paneId };
        return { splitTabs: state.splitTabs.map((candidate) => (candidate.id === tab.id ? focused : candidate)), ...fieldsFromTab(focused) };
      }
      const leaves = freshIds.map((sessionId): LeafNode => ({ type: "leaf", id: newPaneId(), sessionId }));
      const root = buildBalancedTree(leaves);
      const activeLeaf = leaves[leaves.length - 1] ?? null;
      if (!root) return {};
      const tab = createSplitTabState(root, activeLeaf?.id ?? null);
      return {
        splitTabs: [...state.splitTabs, tab],
        pinnedKeys: withoutSessionKeys(state.pinnedKeys, freshIds),
        ...fieldsFromTab(tab),
      };
    });
  },

  // Workspace restore: replace layout state wholesale from a snapshot.
  // fieldsFromTab re-derives the flattened active-tab fields; splitTabActive
  // is only honored when the saved active tab still exists.
  hydrate: (saved) => {
    set(() => {
      const seen = new Set<string>();
      const splitTabs = saved.splitTabs.flatMap((tab): SplitTab[] => {
        const next = getPaneSessionIds(tab.root).reduce<SplitTab | null>((kept, id) => (kept && seen.has(id) ? withoutSession(kept, id) : kept), tab);
        getPaneSessionIds(next?.root ?? null).forEach((id) => seen.add(id));
        return next ? [next] : [];
      });
      const activeTab =
        splitTabs.find((tab) => tab.id === saved.activeSplitTabId) ??
        splitTabs[splitTabs.length - 1] ??
        null;
      return {
        splitTabs,
        titlebarOrder: saved.titlebarOrder,
        pinnedKeys: saved.pinnedKeys ?? [],
        ...fieldsFromTab(activeTab),
        splitTabActive: saved.splitTabActive && activeTab !== null,
      };
    });
  },
});

export const mainLayoutStore = create(createLayoutState);

export const useLayoutStore = scopedStore<LayoutStore, typeof mainLayoutStore>(mainLayoutStore, (scope) => {
  const local = createStore(createLayoutState);
  let syncing = false;
  const syncTabs = (store: typeof local, source: LayoutStore) => {
    const current = store.getState();
    if (source.splitTabs === current.splitTabs && source.pinnedKeys === current.pinnedKeys && source.titlebarOrder === current.titlebarOrder) return;
    const active = source.splitTabs.find((t) => t.id === current.activeSplitTabId);
    store.setState({ splitTabs: source.splitTabs, pinnedKeys: source.pinnedKeys, titlebarOrder: source.titlebarOrder,
      ...fieldsFromTab(active ?? null), splitTabActive: current.splitTabActive && !!active });
  };
  syncTabs(local, mainLayoutStore.getState());
  scope.cleanup.add(mainLayoutStore.subscribe((state) => {
    if (syncing) return;
    syncing = true;
    try { syncTabs(local, state); } finally { syncing = false; }
  }));
  scope.cleanup.add(local.subscribe((state) => {
    if (syncing) return;
    syncing = true;
    try { syncTabs(mainLayoutStore, state); } finally { syncing = false; }
  }));
  return local;
});
