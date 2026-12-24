import { AUTO_FORWARD_TOGGLE, modeFromAutoForward } from "@/utils/detectedPorts";

const TOGGLE = `appSettings.toggles.${AUTO_FORWARD_TOGGLE}`;
const SETTING = "appSettings.detectedPorts";

const REPLACED: Array<{ from: string; to: string; value: (v: unknown) => unknown }> = [
  { from: TOGGLE, to: SETTING, value: (v) => (typeof v === "boolean" ? modeFromAutoForward(v) : v) },
  { from: `sync.settings.${TOGGLE}`, to: `sync.settings.${SETTING}`, value: (v) => v },
];

/** Bool keys that policies written for older versions may still carry. */
export const REPLACED_KEY_IDS = REPLACED.map((r) => r.from);

/** Reads an old key as the one that replaced it; an explicit new key wins. */
export function withReplacedKeys<T>(layer: Record<string, T>): Record<string, T> {
  const present = REPLACED.filter((r) => layer[r.from] !== undefined);
  if (!present.length) return layer;
  const out = { ...layer };
  for (const { from, to, value } of present) {
    out[to] ??= value(layer[from]) as T;
    delete out[from];
  }
  return out;
}
