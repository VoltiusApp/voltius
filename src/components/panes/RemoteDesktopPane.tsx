import { lazy, Suspense } from "react";
import { useSessionStore } from "@/stores/sessionStore";

const DesktopView = lazy(() =>
  import("@/components/desktop/DesktopView").then((m) => ({ default: m.DesktopView })),
);

export function RemoteDesktopPane({ sessionId, visible, active, mobile = false }: {
  sessionId: string; visible: boolean; active: boolean; mobile?: boolean;
}) {
  const ready = useSessionStore((s) => !!s.sessions.find((x) => x.id === sessionId)?.everConnected);
  if (!ready) return null;
  return (
    <Suspense fallback={null}>
      <DesktopView sessionId={sessionId} visible={visible} active={active} compact={mobile} />
    </Suspense>
  );
}
