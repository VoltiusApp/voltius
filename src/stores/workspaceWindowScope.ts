import { createContext, useContext } from "react";
import { useStore, type StoreApi, type UseBoundStore } from "zustand";

export interface WindowScope {
  id: string;
  document: Document;
  stores: Map<symbol, StoreApi<unknown>>;
  cleanup: Set<() => void>;
}

export const WorkspaceWindowContext = createContext<WindowScope | null>(null);
export const useWorkspaceWindow = () => useContext(WorkspaceWindowContext);
export const useWindowDocument = () => useWorkspaceWindow()?.document ?? document;
export const useWindowView = () => windowOf(useWindowDocument());

/** The window a node is shown in; a missing node belongs to the main window. */
export function windowOf(node?: Node | null): typeof window {
  const doc = node && "defaultView" in node ? node as Document : node?.ownerDocument;
  return doc?.defaultView ?? window;
}
const scopes = new Map<string, WindowScope>();
export const windowScope = (id: string) => scopes.get(id);
let interaction: { scope: WindowScope; event: Event } | undefined;

// Imperative UI commands called by a native input event belong to its window.
// Background work never inherits a completed click or keypress.
export const interactionWindow = () => interaction?.event.eventPhase ? interaction.scope : undefined;

/** Destination for user-facing prompts that can also arrive from the backend. */
export function focusedWorkspaceWindow() {
  return interactionWindow() ?? Array.from(scopes.values()).find((scope) => scope.document.hasFocus());
}

export function createWindowScope(id: string, doc: Document) {
  const scope: WindowScope = { id, document: doc, stores: new Map(), cleanup: new Set() };
  scopes.set(id, scope);
  const mark = (event: Event) => { interaction = { scope, event }; };
  const events = ["click", "dblclick", "pointerdown", "pointermove", "pointerup", "mousedown", "mousemove", "mouseup", "keydown", "keyup", "input", "change", "contextmenu", "submit", "drop"];
  for (const event of events) doc.defaultView?.addEventListener(event, mark, true);
  scope.cleanup.add(() => { for (const event of events) doc.defaultView?.removeEventListener(event, mark, true); });
  return scope;
}

export function disposeWindowScope(id: string) {
  const scope = scopes.get(id);
  scope?.cleanup.forEach((cleanup) => cleanup());
  scopes.delete(id);
  if (interaction?.scope === scope) interaction = undefined;
}

/** Select a window-local view store. Account data and backend services keep their existing singleton stores. */
export function scopedStore<S, B extends UseBoundStore<StoreApi<S>>>(main: B, make: (scope: WindowScope) => StoreApi<S>) {
  const key = Symbol();
  const forWindow = (scope?: WindowScope | null): StoreApi<S> => {
    if (!scope) return main;
    let store = scope.stores.get(key) as StoreApi<S> | undefined;
    if (!store) {
      store = make(scope);
      scope.stores.set(key, store as StoreApi<unknown>);
    }
    return store;
  };
  const hook = (select: (s: S) => unknown = (s) => s) => useStore(forWindow(useWorkspaceWindow()), select);
  return Object.assign(hook, main, { forWindow, getState: () => forWindow(interactionWindow()).getState() }) as B & { forWindow: typeof forWindow };
}
