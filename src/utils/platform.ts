import { useEffect, useState } from "react";
import { invoke } from "@/lib/invoke";

/**
 * Host OS reported by the Rust backend (`get_platform`): "android" | "ios" |
 * "linux" | "macos" | "windows". Resolved once and cached for the session.
 *
 * Used to hide host-integration features the platform sandbox can't support
 * (local terminal, serial, local Docker). The backend already fails those
 * operations cleanly. It also scopes the TPM policy (a compromised backend
 * could spoof it), so it is no security boundary.
 */
let cached: Promise<string> | null = null;
let resolved: string | null = null;

export function getPlatform(): Promise<string> {
  if (!cached) {
    cached = invoke<string>("get_platform")
      .catch(() => "unknown")
      .then((p) => {
        resolved = p;
        return p;
      });
  }
  return cached;
}

/** The platform if `get_platform` has already resolved, else null. For sync
 *  callers (the plugin runtime) that cannot await; never a security gate. */
export function getPlatformSync(): string | null {
  return resolved;
}

/** True for the phone platforms (Android, iOS), which render MobileShell. */
export function isMobilePlatform(platform: string | null): boolean {
  return platform === "android" || platform === "ios";
}

/** iOS never runs local network sync (`lan_sync_start` is a no-op there). */
export function runsLocalSync(platform: string | null): boolean {
  return platform !== "ios";
}

/** i18n context selecting the `_ios` wording for copy that promises local sync. */
export function localSyncContext(platform: string | null): "ios" | undefined {
  return runsLocalSync(platform) ? undefined : "ios";
}

/** True when App is rendering MobileShell rather than DesktopShell. Sync, for
 *  non-React callers; false until `get_platform` resolves, so prime it with
 *  `await getPlatform()` first where a wrong answer on the first pass matters. */
export function isMobileShell(): boolean {
  return isMobilePlatform(getPlatformSync());
}

/** React hook: the OS string, or `null` until it resolves. */
export function usePlatform(): string | null {
  const [os, setOs] = useState<string | null>(getPlatformSync);
  useEffect(() => {
    let alive = true;
    getPlatform().then((p) => alive && setOs(p));
    return () => {
      alive = false;
    };
  }, []);
  return os;
}

/** True only once the platform is confirmed Android (false while loading). Use it
 *  for Android-only native bridges (soft keyboard overlay, SAF downloads, share
 *  sheet, system bars); use `useIsMobile` for the phone UI. */
export function useIsAndroid(): boolean {
  return usePlatform() === "android";
}

/** True only once the platform is confirmed iOS (false while loading). */
export function useIsIOS(): boolean {
  return usePlatform() === "ios";
}

/** True only once the platform is confirmed to be a phone (Android or iOS): the
 *  MobileShell UI (sheets, M3 rows, no local shells). False while loading. */
export function useIsMobile(): boolean {
  return isMobilePlatform(usePlatform());
}

const PLATFORM_NAMES: Record<string, string> = { linux: "Linux", macos: "macOS", windows: "Windows", android: "Android", ios: "iOS" };

export function platformName(platform: string): string {
  return PLATFORM_NAMES[platform] ?? platform;
}

const HW_KEYBOARD_ATTR = "data-hw-keyboard";

/** True while Android reports a hardware keyboard (TerminalKeyboard.kt sets `data-hw-keyboard` on <html>). */
export function useHardwareKeyboard(): boolean {
  const root = typeof document === "undefined" ? null : document.documentElement;
  const [attached, setAttached] = useState(() => !!root?.hasAttribute(HW_KEYBOARD_ATTR));
  useEffect(() => {
    if (!root) return;
    const read = () => setAttached(root.hasAttribute(HW_KEYBOARD_ATTR));
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { attributes: true, attributeFilter: [HW_KEYBOARD_ATTR] });
    return () => observer.disconnect();
  }, [root]);
  return attached;
}
