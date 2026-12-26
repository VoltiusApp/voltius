export const DETECTED_PORTS_MODES = ["ask", "selected", "auto", "off"] as const;
export type DetectedPortsMode = (typeof DETECTED_PORTS_MODES)[number];

export const DEFAULT_DETECTED_PORTS: DetectedPortsMode = "ask";

export const DETECTED_PORTS_LABEL_KEYS: Record<DetectedPortsMode, string> = {
  ask: "settings.portForwarding.detectedPorts.options.ask",
  selected: "settings.portForwarding.detectedPorts.options.selected",
  auto: "settings.portForwarding.detectedPorts.options.auto",
  off: "settings.portForwarding.detectedPorts.options.off",
};

export const isDetectedPortsMode = (v: unknown): v is DetectedPortsMode =>
  DETECTED_PORTS_MODES.includes(v as DetectedPortsMode);

/** The on/off toggle older versions store, sync and accept in policies. */
export const AUTO_FORWARD_TOGGLE = "auto-forward";

export const modeFromAutoForward = (on: boolean): DetectedPortsMode => (on ? "auto" : "off");

/** Modes that open detected ports without a click. */
export const isAutomaticMode = (mode: DetectedPortsMode | null | undefined): boolean => mode === "selected" || mode === "auto";

export type PortRange = [number, number];

const MAX_PORT = 65535;

/** "3000, 8000-8999" as ranges; null when any entry is not a port or a range. */
export function parsePortList(text: string): PortRange[] | null {
  const ranges: PortRange[] = [];
  for (const entry of text.replace(/\s*-\s*/g, "-").split(/[\s,]+/).filter(Boolean)) {
    const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(entry);
    if (!match) return null;
    const from = Number(match[1]);
    const to = Number(match[2] ?? match[1]);
    if (from < 1 || to > MAX_PORT || from > to) return null;
    ranges.push([from, to]);
  }
  return ranges;
}

/** The list as it is saved; null when it is not a valid one. */
export function normalizePortList(text: unknown): string | null {
  if (typeof text !== "string") return null;
  return parsePortList(text)?.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(", ") ?? null;
}
