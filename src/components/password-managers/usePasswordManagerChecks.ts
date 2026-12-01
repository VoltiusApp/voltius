import { useEffect } from "react";
import { create } from "zustand";
import i18n from "@/i18n";
import { useToggle } from "@/stores/toggleSettingsStore";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { isMobileShell } from "@/utils/platform";
import { PM_MANAGERS } from "@/services/passwordManagers/api";
import { checkManager, loadLinkDoc, type PendingChange } from "@/services/passwordManagers/check";

const FIRST_CHECK_MS = 30_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

interface PmChangesState {
  pending: PendingChange[];
  open: boolean;
  show: (pending?: PendingChange[]) => void;
  close: () => void;
}

/** Changes found in password managers, waiting for the user's choice. */
export const usePmChangesStore = create<PmChangesState>((set) => ({
  pending: [],
  open: false,
  show: (pending) => set((s) => ({ open: true, pending: pending ?? s.pending })),
  close: () => set({ open: false }),
}));

/** Keeps `pending` and tells the user, with a way to review them. */
export function reportChanges(pending: PendingChange[]): void {
  if (pending.length === 0) return;
  usePmChangesStore.setState({ pending });
  useNotificationStore.getState().addToast({
    source: APP_SOURCE,
    type: "toast",
    severity: "info",
    duration: 15_000,
    message: i18n.t("settings.integrations.passwordManagers.changes.toast", { count: pending.length }),
    action: {
      label: i18n.t("settings.integrations.passwordManagers.changes.review"),
      onClick: () => usePmChangesStore.getState().show(),
    },
  });
}

/** Quiet checks of every linked password manager: soon after start, then every six hours. */
export async function checkLinkedManagers(): Promise<PendingChange[]> {
  const doc = await loadLinkDoc();
  const pending: PendingChange[] = [];
  for (const manager of PM_MANAGERS) {
    if (!doc.links.some((l) => l.manager === manager)) continue;
    try {
      pending.push(...(await checkManager(manager, true)).pending);
    } catch {
      // A manager that can't answer quietly is simply skipped until the next round.
    }
  }
  return pending;
}

export function usePasswordManagerChecks(): void {
  const [enabled] = useToggle("password-manager-changes");
  useEffect(() => {
    if (!enabled || isMobileShell()) return;
    let alive = true;
    const run = () => void checkLinkedManagers().then((p) => alive && reportChanges(p));
    const first = setTimeout(run, FIRST_CHECK_MS);
    const every = setInterval(run, CHECK_EVERY_MS);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(every);
    };
  }, [enabled]);
}
