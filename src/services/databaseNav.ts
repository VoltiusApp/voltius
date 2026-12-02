// Reaching the database page and its sessions from outside the page (title
// bar, app commands). The page owns closing — it asks about open transactions
// and unsaved edits — so it registers how a close request is handled while it
// is mounted. No handler means no page, and without the page no session is open.
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { useUIStore } from "@/stores/uiStore";

type CloseHandler = (sessionId: string) => void;

let closeHandler: CloseHandler | null = null;

/** Shows the database page, which stays hidden while SFTP or the home view covers it. */
export function showDatabasePage(): void {
  useUIStore.getState().showPage("databases");
}

/** Shows the database page with `sessionId` selected. */
export function openDatabaseSession(sessionId: string): void {
  showDatabasePage();
  useDatabaseWorkbench.getState().setActiveSession(sessionId);
}

/** Registers the database page's close handling; returns the unregister function. */
export function registerDatabaseSessionCloser(handler: CloseHandler): () => void {
  closeHandler = handler;
  return () => {
    if (closeHandler === handler) closeHandler = null;
  };
}

/** Closes a session the way the database page would, confirming first when needed. */
export function requestDatabaseSessionClose(sessionId: string): void {
  closeHandler?.(sessionId);
}
