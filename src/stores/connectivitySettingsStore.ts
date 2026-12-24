import { create } from "zustand";
import { persist } from "zustand/middleware";
import { writeAndTouch, writeAndTouchUnlessLocked } from "./appSettingsTimestampStore";
import { getToggle, hostToggle } from "./toggleSettingsStore";
import { inPolicyRange, isEnforcedLock, policyRange } from "./policyStore";
import { storeSetting } from "@/services/policy/effectiveCore";
import { DEFAULT_KEEPALIVE_PRESET, type KeepalivePreset } from "@/utils/keepalive";
import { DEFAULT_DETECTED_PORTS, isDetectedPortsMode, parsePortList, type DetectedPortsMode, type PortRange } from "@/utils/detectedPorts";
import type { CustomProxyMode, ProxyMode } from "@/types";
import { CONNECTIVITY_SETTINGS_VERSION, migrateConnectivitySettings } from "./connectivitySettingsMigration";

export const DETACHED_TTL_HOURS = [1, 6, 12, 24, 72, 168] as const;
export type DetachedTtlHours = (typeof DETACHED_TTL_HOURS)[number];
export const DEFAULT_DETACHED_TTL_HOURS: DetachedTtlHours = 24;

export const DEFAULT_AUTH_TIMEOUT_SECS = 30;
export const MIN_AUTH_TIMEOUT_SECS = 5;
export const MAX_AUTH_TIMEOUT_SECS = 600;

export type GlobalProxyMode = "none" | "system" | CustomProxyMode;

export interface GlobalProxy {
  mode: GlobalProxyMode;
  host?: string;
  port?: number;
  username?: string;
}

const CUSTOM_PROXY_MODES: CustomProxyMode[] = ["socks5", "http", "https"];
export const GLOBAL_PROXY_MODES: GlobalProxyMode[] = ["none", "system", ...CUSTOM_PROXY_MODES];
export const HOST_PROXY_MODES: ProxyMode[] = ["direct", "system", ...CUSTOM_PROXY_MODES];
export const DEFAULT_GLOBAL_PROXY: GlobalProxy = { mode: "none" };

interface ConnectivitySettings {
  keepalivePreset: KeepalivePreset;
  authTimeoutSecs: number;
  detachedTtlHours: DetachedTtlHours;
  detectedPorts: DetectedPortsMode;
  /** Ports and ranges the "selected" mode forwards, e.g. "3000, 8000-8999". */
  forwardPorts: string;
  proxy: GlobalProxy;
}

type Setting = keyof ConnectivitySettings;
type Setter<K extends Setting> = (value: ConnectivitySettings[K]) => void;

interface ConnectivitySettingsState extends ConnectivitySettings {
  setKeepalivePreset: Setter<"keepalivePreset">;
  setAuthTimeoutSecs: Setter<"authTimeoutSecs">;
  setDetachedTtlHours: Setter<"detachedTtlHours">;
  setDetectedPorts: Setter<"detectedPorts">;
  setForwardPorts: Setter<"forwardPorts">;
  setProxy: Setter<"proxy">;
}

const policyKey = (field: Setting) => `appSettings.${field}`;
export const AUTH_TIMEOUT_POLICY_KEY = policyKey("authTimeoutSecs");
export const DETECTED_PORTS_POLICY_KEY = policyKey("detectedPorts");
export const FORWARD_PORTS_POLICY_KEY = policyKey("forwardPorts");

function touchedSetter<K extends Setting>(set: (partial: Pick<ConnectivitySettings, K>) => void, field: K): Setter<K> {
  return (value) => {
    const write = () => set({ [field]: value } as Pick<ConnectivitySettings, K>);
    // The proxy stays writable under a lock so the user can fill in the username the lock leaves open.
    if (field === "proxy") writeAndTouch(policyKey(field), write);
    else writeAndTouchUnlessLocked(policyKey(field), write);
  };
}

export const useConnectivitySettingsStore = create<ConnectivitySettingsState>()(
  persist(
    (set) => ({
      keepalivePreset: DEFAULT_KEEPALIVE_PRESET,
      setKeepalivePreset: touchedSetter(set, "keepalivePreset"),
      authTimeoutSecs: DEFAULT_AUTH_TIMEOUT_SECS,
      setAuthTimeoutSecs: touchedSetter(set, "authTimeoutSecs"),
      detachedTtlHours: DEFAULT_DETACHED_TTL_HOURS,
      setDetachedTtlHours: touchedSetter(set, "detachedTtlHours"),
      detectedPorts: DEFAULT_DETECTED_PORTS,
      setDetectedPorts: touchedSetter(set, "detectedPorts"),
      forwardPorts: "",
      setForwardPorts: touchedSetter(set, "forwardPorts"),
      proxy: DEFAULT_GLOBAL_PROXY,
      setProxy: touchedSetter(set, "proxy"),
    }),
    {
      name: "voltius-connectivity-settings",
      version: CONNECTIVITY_SETTINGS_VERSION,
      migrate: (persisted, version) => migrateConnectivitySettings(persisted, version) as ConnectivitySettingsState,
    },
  ),
);

const keepaliveSetting = storeSetting(useConnectivitySettingsStore, "keepalivePreset", policyKey("keepalivePreset"));
const authTimeoutSetting = storeSetting(useConnectivitySettingsStore, "authTimeoutSecs", AUTH_TIMEOUT_POLICY_KEY);
const detachedTtlSetting = storeSetting(useConnectivitySettingsStore, "detachedTtlHours", policyKey("detachedTtlHours"));
const detectedPortsSetting = storeSetting(useConnectivitySettingsStore, "detectedPorts", DETECTED_PORTS_POLICY_KEY);
const forwardPortsSetting = storeSetting(useConnectivitySettingsStore, "forwardPorts", FORWARD_PORTS_POLICY_KEY);
const proxySetting = storeSetting(useConnectivitySettingsStore, "proxy", policyKey("proxy"));

/** Global default keepalive preset, used when a host has none of its own. */
export const getGlobalKeepalivePreset = keepaliveSetting.get;

function resolveHostOverride<T>(key: string, global: T, perHost: T | undefined): T {
  if (perHost === undefined || isEnforcedLock(key)) return global;
  return inPolicyRange(policyRange(key), perHost) ? perHost : global;
}

export function resolveHostKeepalive(perHost: KeepalivePreset | undefined): KeepalivePreset {
  return resolveHostOverride(policyKey("keepalivePreset"), getGlobalKeepalivePreset(), perHost);
}

export const useGlobalKeepalivePreset = (): [KeepalivePreset, (p: KeepalivePreset) => void] => [
  keepaliveSetting.use(),
  useConnectivitySettingsStore((s) => s.setKeepalivePreset),
];

export const getGlobalAuthTimeoutSecs = authTimeoutSetting.get;

export function resolveHostAuthTimeout(perHost: number | undefined): number {
  return Math.round(resolveHostOverride(AUTH_TIMEOUT_POLICY_KEY, getGlobalAuthTimeoutSecs(), perHost));
}

export const useGlobalAuthTimeoutSecs = (): [number, (s: number) => void] => [
  authTimeoutSetting.use(),
  useConnectivitySettingsStore((s) => s.setAuthTimeoutSecs),
];

export const getGlobalDetachedTtlHours = detachedTtlSetting.get;

export function resolveDetachedTtlSecs(): number | null {
  return getToggle("detached-session-ttl") ? getGlobalDetachedTtlHours() * 3600 : null;
}

export const useDetachedTtlHours = (): [DetachedTtlHours, (h: DetachedTtlHours) => void] => [
  detachedTtlSetting.use(),
  useConnectivitySettingsStore((s) => s.setDetachedTtlHours),
];

export const getGlobalDetectedPorts = detectedPortsSetting.get;

/** A mode this version does not know, saved by a newer one, reads as unset. */
export function resolveHostDetectedPorts(perHost: DetectedPortsMode | undefined): DetectedPortsMode {
  return resolveHostOverride(DETECTED_PORTS_POLICY_KEY, getGlobalDetectedPorts(), isDetectedPortsMode(perHost) ? perHost : undefined);
}

export const useGlobalDetectedPorts = (): [DetectedPortsMode, (m: DetectedPortsMode) => void] => [
  detectedPortsSetting.use(),
  useConnectivitySettingsStore((s) => s.setDetectedPorts),
];

export const getGlobalForwardPorts = forwardPortsSetting.get;

/** A host's own list counts only while the host itself is set to "selected"; an empty one uses the global list. */
export function resolveHostForwardPorts(host: { detected_ports?: DetectedPortsMode; forward_ports?: string }): PortRange[] {
  const selects = host.detected_ports === "selected" && !isEnforcedLock(DETECTED_PORTS_POLICY_KEY);
  const list = resolveHostOverride(FORWARD_PORTS_POLICY_KEY, getGlobalForwardPorts(), (selects && host.forward_ports) || undefined);
  return parsePortList(list) ?? [];
}

export const useGlobalForwardPorts = (): [string, (ports: string) => void] => [
  forwardPortsSetting.use(),
  useConnectivitySettingsStore((s) => s.setForwardPorts),
];

export function resolvePersistSession(perHost: boolean | undefined): boolean {
  return hostToggle("persistent-sessions", perHost);
}

export const getGlobalProxy = proxySetting.get;

export const useGlobalProxy = (): [GlobalProxy, (p: GlobalProxy) => void] => [
  proxySetting.use(),
  useConnectivitySettingsStore((s) => s.setProxy),
];
