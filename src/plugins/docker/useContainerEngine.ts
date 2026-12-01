import { useEffect, useState } from "react";
import type { ContainerEngine, DockerTarget } from "@/plugins/api";
import { dockerEngine } from "./services";

export const ENGINE_NAMES: Record<ContainerEngine, string> = { docker: "Docker", podman: "Podman" };

export function useContainerEngine(target: DockerTarget | null): ContainerEngine | null {
  const [engine, setEngine] = useState<ContainerEngine | null>(null);
  const sessionId = target?.sessionId;
  const isRemote = target?.isRemote;
  useEffect(() => {
    setEngine(null);
    if (!target) return;
    let live = true;
    dockerEngine(target)
      .catch(() => null)
      .then((e) => { if (live) setEngine(e); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, isRemote]);
  return engine;
}
