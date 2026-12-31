import { useEffect } from "react";
import { getAccountMode } from "@/services/account";
import { lockApp, recordLastActive, setHideInRecents } from "@/services/appLock";
import { isLeaveLockSuppressed } from "@/services/leaveLockSuppression";
import { useAppLockStore } from "@/stores/appLockStore";
import { useEffectiveLockSettings } from "@/hooks/useEffectiveLockSettings";
import { useSecurityStore } from "@/stores/securityStore";
import { canLockApp } from "@/utils/accountMode";
import { IMMEDIATELY } from "@/utils/sessionTimeout";

const CHECK_INTERVAL_MS = 5000;
const IMMEDIATE_IDLE_MINUTES = 5;
const ACTIVITY_EVENTS = ["pointerdown", "mousemove", "keydown", "touchstart", "voltius:terminal-window-activity"] as const;

export function useSessionExpiration(ready = true): void {
  const { sessionTimeoutMinutes } = useEffectiveLockSettings();
  const systemAuthUnlock = useSecurityStore((s) => s.systemAuthUnlock);

  useEffect(() => {
    if (!ready || sessionTimeoutMinutes === null || sessionTimeoutMinutes < 0) return;

    const immediate = sessionTimeoutMinutes === IMMEDIATELY;
    const timeoutMs = (immediate ? IMMEDIATE_IDLE_MINUTES : sessionTimeoutMinutes) * 60_000;
    let lastActivityAt = Date.now();
    let recordedAt = 0;
    let lockable = false;
    let disposed = false;
    let lockInProgress = false;
    let unlistenResize: (() => void) | null = null;
    let hidingFromRecents = false;

    getAccountMode()
      .then((mode) => {
        lockable = canLockApp(mode, systemAuthUnlock);
        // Android snapshots recents before visibilitychange reaches us, so the lock alone can't cover it.
        if (immediate && lockable && !disposed) {
          hidingFromRecents = true;
          void setHideInRecents(true);
        }
      })
      .catch(() => { lockable = false; });

    const lockNow = () => {
      if (lockInProgress || disposed || !lockable || useAppLockStore.getState().kind) return;
      lockInProgress = true;
      lockApp({ automatic: true })
        .catch(() => {})
        .finally(() => {
          lockInProgress = false;
          lastActivityAt = Date.now();
        });
    };

    const lockOnLeave = () => {
      if (immediate && !isLeaveLockSuppressed()) lockNow();
    };

    const persistActivity = () => {
      if (recordedAt === lastActivityAt) return;
      recordedAt = lastActivityAt;
      void recordLastActive(lastActivityAt);
    };

    const checkIdle = () => {
      if (Date.now() - lastActivityAt >= timeoutMs) lockNow();
      else persistActivity();
    };

    const recordActivity = () => {
      if (!lockInProgress && !disposed) lastActivityAt = Date.now();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        persistActivity();
        lockOnLeave();
      } else checkIdle();
    };

    if (immediate) {
      import("@tauri-apps/api/window")
        .then(async ({ getCurrentWindow }) => {
          const win = getCurrentWindow();
          const unlisten = await win.onResized(() => {
            void win.isMinimized().then((min) => { if (min) lockOnLeave(); }).catch(() => {});
          });
          if (disposed) unlisten();
          else unlistenResize = unlisten;
        })
        .catch(() => {});
    }

    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, recordActivity, { passive: true });
    window.addEventListener("focus", checkIdle);
    document.addEventListener("visibilitychange", onVisibilityChange);
    persistActivity();
    const intervalId = window.setInterval(checkIdle, CHECK_INTERVAL_MS);
    const unsubscribeLock = useAppLockStore.subscribe((s, prev) => {
      if (prev.kind && !s.kind) lastActivityAt = Date.now();
    });

    return () => {
      disposed = true;
      if (hidingFromRecents) void setHideInRecents(false);
      window.clearInterval(intervalId);
      unsubscribeLock();
      unlistenResize?.();
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, recordActivity);
      window.removeEventListener("focus", checkIdle);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [ready, sessionTimeoutMinutes, systemAuthUnlock]);
}
