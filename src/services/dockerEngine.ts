import type { ContainerEngine } from "@/types";

const KEY = "voltius:docker-engine";

function read(): Record<string, ContainerEngine> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

/** The engine picked for this host on this device; unset runs Docker, or Podman where Docker is missing. */
export function dockerEngineFor(connectionId: string | undefined): ContainerEngine | undefined {
  const engine = connectionId ? read()[connectionId] : undefined;
  return engine === "docker" || engine === "podman" ? engine : undefined;
}

export function setDockerEngineFor(connectionId: string | undefined, engine: ContainerEngine | undefined): void {
  if (!connectionId) return;
  const prefs = read();
  if (engine) prefs[connectionId] = engine;
  else delete prefs[connectionId];
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Private mode or full storage: the pick isn't remembered.
  }
}
