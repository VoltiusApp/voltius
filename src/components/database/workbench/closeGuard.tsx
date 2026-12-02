// Closing tabs and sessions without losing work. Any part of the shell (tab
// strip, shortcuts, palette, session strip, explorer menu) asks through these
// functions; the single <CloseConfirmHost/> on the page shows the question
// when a tab holds unsaved work or a transaction is still open.
import { create } from "zustand";
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { findSession, useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { clearUnsaved, hasUnsavedChanges } from "./table/unsavedRegistry";
import { sessionCloseRisk, tabNeedsConfirm, type SessionCloseRisk } from "./tabModel";
import { useSessionHost, type SessionHost } from "./sessionHost";

type Pending =
  | { kind: "tabs"; sessionId: string; tabIds: string[]; unsaved: string[] }
  | { kind: "session"; sessionId: string; name: string; risk: SessionCloseRisk };

const usePendingClose = create<{ pending: Pending | null }>(() => ({ pending: null }));

function setPending(pending: Pending | null) {
  usePendingClose.setState({ pending });
}

/** Closes tabs right away, dropping their unsaved-work markers. */
export function closeTabsNow(sessionId: string, tabIds: readonly string[]): void {
  const { closeTab } = useDatabaseWorkbench.getState();
  for (const tabId of tabIds) {
    clearUnsaved(tabId);
    closeTab(sessionId, tabId);
  }
}

/** Closes tabs, asking first when one of them holds unsaved work. */
export function requestCloseTabs(sessionId: string, tabIds: readonly string[]): void {
  const session = findSession(sessionId);
  if (!session || !tabIds.length) return;
  const unsaved = session.tabs
    .filter((tab) => tabIds.includes(tab.id) && tabNeedsConfirm(tab, hasUnsavedChanges))
    .map((tab) => tab.title);
  if (!unsaved.length) return closeTabsNow(sessionId, tabIds);
  setPending({ kind: "tabs", sessionId, tabIds: [...tabIds], unsaved });
}

/** Disconnects a session, asking first while a transaction is open or tabs hold unsaved work. */
export function requestCloseSession(sessionId: string, host: SessionHost): void {
  const session = findSession(sessionId);
  if (!session) return;
  const risk = sessionCloseRisk(session, hasUnsavedChanges);
  if (!risk) {
    void host.close(sessionId);
    return;
  }
  setPending({ kind: "session", sessionId, name: session.name, risk });
}

function useMessage(pending: Pending): { title: string; message: string; confirm: string } {
  const { t } = useTranslation();
  if (pending.kind === "tabs")
    return {
      title: t("database.workbench.close.tabsTitle", { count: pending.unsaved.length }),
      message: t("database.workbench.close.tabsMessage", {
        count: pending.unsaved.length,
        names: pending.unsaved.join(", "),
      }),
      confirm: t("database.workbench.close.discard"),
    };
  const lines = [];
  if (pending.risk.transaction !== null)
    lines.push(t("database.workbench.close.transaction", { count: pending.risk.transaction }));
  if (pending.risk.unsavedTabs)
    lines.push(t("database.workbench.close.unsavedTabs", { count: pending.risk.unsavedTabs }));
  return {
    title: t("database.workbench.close.sessionTitle", { name: pending.name }),
    message: lines.join(" "),
    confirm: t("database.workbench.close.disconnect"),
  };
}

function CloseConfirm({ pending }: { pending: Pending }) {
  const host = useSessionHost();
  const text = useMessage(pending);
  const confirm = () => {
    setPending(null);
    if (pending.kind === "tabs") closeTabsNow(pending.sessionId, pending.tabIds);
    else void host.close(pending.sessionId);
  };
  return (
    <ConfirmModal
      title={text.title}
      message={text.message}
      confirmLabel={text.confirm}
      tone="warning"
      icon={pending.kind === "tabs" ? "lucide:file-warning" : "lucide:unplug"}
      onConfirm={confirm}
      onCancel={() => setPending(null)}
    />
  );
}

/** Render once inside the SessionHostProvider. */
export function CloseConfirmHost() {
  const pending = usePendingClose((s) => s.pending);
  return pending ? <CloseConfirm pending={pending} /> : null;
}
