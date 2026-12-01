import { useEffect, useState } from "react";
import type { ContainerEngine, DockerEngineState, DockerTarget } from "@/plugins/api";
import { dockerEngine, dockerSelectEngine } from "./services";

export const ENGINE_NAMES: Record<ContainerEngine, string> = { docker: "Docker", podman: "Podman" };

const NONE: DockerEngineState = { available: [], selected: null };

export function useContainerEngine(target: DockerTarget | null): DockerEngineState & { select: (engine: ContainerEngine) => void } {
  const [state, setState] = useState<DockerEngineState>(NONE);
  const sessionId = target?.sessionId;
  const isRemote = target?.isRemote;
  useEffect(() => {
    setState(NONE);
    if (!target) return;
    let live = true;
    dockerEngine(target)
      .catch(() => NONE)
      .then((s) => { if (live) setState(s); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, isRemote]);
  const select = (engine: ContainerEngine) => {
    if (!target) return;
    dockerSelectEngine(target, engine);
    setState((s) => ({ ...s, selected: engine }));
  };
  return { ...state, select };
}
