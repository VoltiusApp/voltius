import { useEffect, useMemo, useState } from "react";
import type { PluginAPI, PluginSession } from "@/plugins/api";

/** Only expose detection for this exact session lifetime, even before effects run. */
export function useIsProxmoxHost(
  api: PluginAPI | null,
  session: PluginSession | null | undefined,
): boolean | null {
  const scope = useMemo(() => ({}), [api, session?.id, session?.connectionId, session?.status, session?.type]);
  const [result, setResult] = useState<{ scope: object; value: boolean } | null>(null);
  const connectionId = session?.connectionId;
  const connected = session?.status === "connected" && session?.type === "ssh";

  useEffect(() => {
    if (!api || !connectionId || !connected) return;
    let cancelled = false;
    void api.connections.get(connectionId).then(
      (c) => { if (!cancelled) setResult({ scope, value: c?.distro === "proxmox" }); },
      () => { if (!cancelled) setResult({ scope, value: false }); },
    );
    return () => { cancelled = true; };
  }, [api, connectionId, connected, scope]);

  return connected && result?.scope === scope ? result.value : null;
}
