import { create } from "zustand";
import { persist } from "zustand/middleware";
import { writeAndTouch, writeAndTouchUnlessLocked } from "./appSettingsTimestampStore";
import { getToggle, hostToggle } from "./toggleSettingsStore";
import { inPolicyRange, isEnforcedLock, policyRange } from "./policyStore";
import { storeSetting } from "@/services/policy/effectiveCore";
import { DEFAULT_KEEPALIVE_PRESET, type KeepalivePreset } from "@/utils/keepalive";
import type { CustomProxyMode, LoginScript, ProxyMode } from "@/types";
import { normalizeLoginScripts } from "@/services/loginScripts";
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
  proxy: GlobalProxy;
  loginScripts: LoginScript[];
}

type Setting = keyof ConnectivitySettings;
type Setter<K extends Setting> = (value: ConnectivitySettings[K]) => void;

interface ConnectivitySettingsState extends ConnectivitySettings {
  setKeepalivePreset: Setter<"keepalivePreset">;
  setAuthTimeoutSecs: Setter<"authTimeoutSecs">;
  setDetachedTtlHours: Setter<"detachedTtlHours">;
  setProxy: Setter<"proxy">;
  setLoginScripts: Setter<"loginScripts">;
}

const policyKey = (field: Setting) => `appSettings.${field}`;
export const AUTH_TIMEOUT_POLICY_KEY = policyKey("authTimeoutSecs");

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
      proxy: DEFAULT_GLOBAL_PROXY,
      setProxy: touchedSetter(set, "proxy"),
      loginScripts: [],
      setLoginScripts: touchedSetter(set, "loginScripts"),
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
const proxySetting = storeSetting(useConnectivitySettingsStore, "proxy", policyKey("proxy"));
const loginScriptsSetting = storeSetting(useConnectivitySettingsStore, "loginScripts", policyKey("loginScripts"));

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

export function resolvePersistSession(perHost: boolean | undefined): boolean {
  return hostToggle("persistent-sessions", perHost);
}

export const getGlobalProxy = proxySetting.get;

/** The app-wide SSH login scripts, applied to hosts that do not override them. */
export const getGlobalLoginScripts = (): LoginScript[] =>
  normalizeLoginScripts(loginScriptsSetting.get()) ?? [];

/** A host's own list wins; undefined inherits the app default, [] disables them.
 *  A malformed or invalid host list is ignored (disables) rather than run in part. */
export function resolveHostLoginScripts(perHost: LoginScript[] | undefined): LoginScript[] {
  const own = perHost === undefined ? undefined : normalizeLoginScripts(perHost) ?? [];
  return resolveHostOverride(policyKey("loginScripts"), getGlobalLoginScripts(), own);
}

export const useGlobalLoginScripts = (): [LoginScript[], (scripts: LoginScript[]) => void] => [
  loginScriptsSetting.use(),
  useConnectivitySettingsStore((s) => s.setLoginScripts),
];

export const useGlobalProxy = (): [GlobalProxy, (p: GlobalProxy) => void] => [
  proxySetting.use(),
  useConnectivitySettingsStore((s) => s.setProxy),
];
