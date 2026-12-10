import { useEffect } from "react";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { isSessionScreen } from "@/stores/mobileNavCore";

export function useLeaveWhenSessionGone(sessionId: string, gone: boolean): void {
  const pop = useMobileNavStore((s) => s.pop);
  useEffect(() => {
    if (!gone) return;
    const { stack } = useMobileNavStore.getState();
    const top = stack[stack.length - 1];
    if (top && isSessionScreen(top) && top.sessionId === sessionId) pop();
  }, [gone, sessionId, pop]);
}
