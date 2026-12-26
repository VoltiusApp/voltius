import { useWindowView, useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { moveTerminalTab } from "@/services/terminalWindows";
import { useEffect } from "react";
import i18n from "@/i18n";
import { shouldSuppressDragClick, useDragStore } from "@/stores/dragStore";
import { findSessionPane, useLayoutStore } from "@/stores/layoutStore";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { useSessionStore } from "@/stores/sessionStore";
import { duplicateSession } from "@/services/duplicateSession";
import { activateSplitTabPane } from "@/services/tabActivation";
import { getToggle } from "@/stores/toggleSettingsStore";
import { resolveTitlebarTarget, stackKey, stackMemberKeys, titlebarGroupOf } from "@/utils/titlebarItems";

export function usePaneDragController() {
  const scope = useWorkspaceWindow();
  const view = useWindowView();
  const doc = view.document;
  const isPointerDown = useDragStore((s) => s.isPointerDown);

  useEffect(() => {
    if (!isPointerDown) return;

    // Suppress native text selection for the whole drag gesture — without this
    // the cursor sweeping the pane header title or the minimap gutter selects
    // their text. Cleared on drag end via the cleanup below.
    const body = doc.body;
    const prevUserSelect = body.style.userSelect;
    const prevWebkitUserSelect = body.style.webkitUserSelect;
    body.style.userSelect = "none";
    body.style.webkitUserSelect = "none";
    view.getSelection()?.removeAllRanges();

    const dragStore = useDragStore.forWindow(scope);
    // A small overshoot is common while reordering tabs against a window edge.
    const pastEdge = (e: MouseEvent) => e.clientX < -24 || e.clientY < -24 || e.clientX > view.innerWidth + 24 || e.clientY > view.innerHeight + 24;
    const tearOff = () => {
      const drag = dragStore.getState();
      if (!drag.isDragging || drag.dragType !== "tab") return false;
      const key = drag.sourceTitlebarKey?.startsWith("split:") ? drag.sourceTitlebarKey : drag.sessionId && `session:${drag.sessionId}`;
      if (!key) return false;
      drag.cancelDrag();
      if (drag.groupSessionIds) void moveTerminalTab(key, "new", drag.groupSessionIds);
      else void moveTerminalTab(key, "new");
      return true;
    };

    let leftWindow = false;
    const onMove = (e: MouseEvent) => {
      if (leftWindow && !e.buttons) {
        dragStore.getState().cancelDrag();
        return;
      }
      leftWindow = false;
      dragStore.getState().updatePointer(e.clientX, e.clientY);
      if (e.buttons === 1 && pastEdge(e)) tearOff();
    };

    const onUp = (e: MouseEvent | PointerEvent) => {
      if (pastEdge(e) && tearOff()) return;
      const drag = useDragStore.forWindow(scope).getState();
      const layout = useLayoutStore.forWindow(scope).getState();
      if (drag.isDragging && drag.dropTarget) {
        // Ctrl+drag a tab onto a drop zone duplicates the session instead of moving it.
        if (drag.dragType === "tab" && e.ctrlKey && drag.sessionId && drag.dropTarget.type !== "titlebar") {
          const anchor = drag.dropTarget.type === "pane"
            ? { paneId: drag.dropTarget.paneId }
            : { sessionId: drag.dropTarget.sessionId };
          const duplicated = duplicateSession(drag.sessionId, drag.dropTarget.position, anchor);
          if (!duplicated) {
            useNotificationStore.getState().addToast({
              source: APP_SOURCE,
              type: "toast",
              message: i18n.t("panes.dragToast.cannotDuplicate"),
              severity: "info",
              duration: 2500,
            });
          }
          useDragStore.forWindow(scope).getState().endDrag();
          return;
        }
        if (drag.dragType === "tab") {
          if (drag.sourceTitlebarKey && drag.dropTarget.type === "titlebar") {
            if (!drag.fromStackList) {
              const placement = drag.dropTarget.placement ?? "after";
              const order = layout.titlebarOrder;
              layout.reorderTitlebarItem(
                drag.groupSessionIds?.map((id) => `session:${id}`) ?? stackMemberKeys(order, drag.sourceTitlebarKey, titlebarGroupOf),
                resolveTitlebarTarget(order, drag.dropTarget.targetKey ?? null, placement, titlebarGroupOf),
                placement,
              );
            }
            useDragStore.forWindow(scope).getState().endDrag();
            return;
          }
          if (!drag.sessionId) {
            useDragStore.forWindow(scope).getState().endDrag();
            return;
          }

          const existing = findSessionPane(layout.splitTabs, drag.sessionId);
          if (existing) {
            activateSplitTabPane(existing.tabId, existing.paneId);
            useNotificationStore.getState().addToast({
              source: APP_SOURCE,
              type: "toast",
              message: i18n.t("panes.dragToast.alreadyVisible"),
              severity: "info",
              duration: 2500,
            });
          } else if (drag.dropTarget.type === "session" && drag.dropTarget.sessionId) {
            layout.createSplitTab(drag.dropTarget.sessionId, drag.sessionId, drag.dropTarget.position);
            useSessionStore.forWindow(scope).getState().setActive(drag.sessionId);
          } else if (drag.dropTarget.type === "pane" && drag.dropTarget.paneId) {
            layout.splitPane(drag.dropTarget.paneId, drag.sessionId, drag.dropTarget.position);
            useSessionStore.forWindow(scope).getState().setActive(drag.sessionId);
          } else {
            useNotificationStore.getState().addToast({
              source: APP_SOURCE,
              type: "toast",
              message: i18n.t("panes.dragToast.invalidDropTarget"),
              severity: "info",
              duration: 2500,
            });
          }
        } else if (drag.dragType === "pane" && drag.sourcePaneId && drag.dropTarget.type === "titlebar") {
          const detachedSessionId = layout.detachPane(drag.sourcePaneId);
          if (detachedSessionId) {
            const placement = drag.dropTarget.placement ?? "after";
            const order = layout.titlebarOrder;
            const group = titlebarGroupOf(detachedSessionId);
            const hostKeys = getToggle("group-tabs-by-host") && group
              ? stackMemberKeys(order, stackKey(group), titlebarGroupOf).filter((key) => key !== `session:${detachedSessionId}`)
              : [];
            const [targetKey, where] = hostKeys.length
              ? [hostKeys[hostKeys.length - 1], "after" as const]
              : [resolveTitlebarTarget(order, drag.dropTarget.targetKey ?? null, placement, titlebarGroupOf), placement];
            layout.placeTitlebarItem(`session:${detachedSessionId}`, targetKey, where);
            useSessionStore.forWindow(scope).getState().setActive(detachedSessionId);
          }
        } else if (drag.dragType === "pane" && drag.sourcePaneId && drag.dropTarget.type === "pane" && drag.dropTarget.paneId) {
          layout.movePane(drag.sourcePaneId, drag.dropTarget.paneId, drag.dropTarget.position);
          if (drag.sessionId) useSessionStore.forWindow(scope).getState().setActive(drag.sessionId);
        }
      }
      useDragStore.forWindow(scope).getState().endDrag();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") useDragStore.forWindow(scope).getState().cancelDrag();
    };

    // A lost mouseup used to strand isPointerDown, killing every later click.
    const onAbort = () => useDragStore.forWindow(scope).getState().cancelDrag();

    const onLeave = (event: MouseEvent) => {
      if (event.buttons === 1 && !event.relatedTarget && dragStore.getState().dragType === "tab") {
        if (pastEdge(event)) tearOff();
        else {
          leftWindow = true;
          dragStore.getState().setDropTarget(null);
        }
        return;
      }
      onAbort();
    };

    view.addEventListener("mousemove", onMove);
    view.addEventListener("mouseup", onUp);
    view.addEventListener("pointerup", onUp);
    view.addEventListener("pointercancel", onAbort);
    view.addEventListener("blur", onAbort);
    doc.addEventListener("mouseleave", onLeave);
    view.addEventListener("keydown", onKeyDown);
    return () => {
      view.removeEventListener("mousemove", onMove);
      view.removeEventListener("mouseup", onUp);
      view.removeEventListener("pointerup", onUp);
      view.removeEventListener("pointercancel", onAbort);
      view.removeEventListener("blur", onAbort);
      doc.removeEventListener("mouseleave", onLeave);
      view.removeEventListener("keydown", onKeyDown);
      body.style.userSelect = prevUserSelect;
      body.style.webkitUserSelect = prevWebkitUserSelect;
    };
  }, [isPointerDown, doc, view, scope]);
}

export { shouldSuppressDragClick };
