import type { ContainerEngine, DockerEngineState } from "@/plugins/api";
import { useDockerT } from "../runtime";
import { ENGINE_NAMES } from "../useContainerEngine";

export const SELECTED_TONE = "bg-[color-mix(in_srgb,var(--t-accent)_15%,transparent)] text-(--t-accent)";

/** A Docker / Podman switch where both are installed, else the one engine's name. */
export function EngineSwitch({ available, selected, onSelect, className = "" }: DockerEngineState & {
  onSelect: (engine: ContainerEngine) => void;
  className?: string;
}) {
  const t = useDockerT();
  if (available.length > 1) {
    return (
      <div role="radiogroup" aria-label={t("engineSwitch")} title={t("engineSwitch")} className={`flex rounded-md overflow-hidden bg-(--t-bg-base) border border-(--t-border) divide-x divide-(--t-border) ${className}`}>
        {available.map((engine) => (
          <button
            key={engine}
            type="button"
            role="radio"
            aria-checked={selected === engine}
            data-docker-engine-option={engine}
            onClick={() => selected !== engine && onSelect(engine)}
            className={`px-1.5 py-0.5 text-[10px] font-medium transition-colors ${selected === engine ? SELECTED_TONE : "text-(--t-text-dim) hover:text-(--t-text-primary)"}`}
          >
            {ENGINE_NAMES[engine]}
          </button>
        ))}
      </div>
    );
  }
  if (!selected) return null;
  return (
    <span data-docker-engine={selected} title={t("engine")} className={`px-1 text-[10px] text-(--t-text-muted) ${className}`}>
      {ENGINE_NAMES[selected]}
    </span>
  );
}
