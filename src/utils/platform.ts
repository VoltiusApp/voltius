import { useEffect, useState } from "react";
import { invoke } from "@/lib/invoke";
import { isHardwareKey, KEYBOARD_INSET_PX } from "@/utils/hardwareKeyboardCore";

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

export const knownPlatformName = (platform: string | null): string | undefined => PLATFORM_NAMES[platform ?? ""];

export function platformName(platform: string): string {
  return knownPlatformName(platform) ?? platform;
}

const HW_KEYBOARD_ATTR = "data-hw-keyboard";

/** The soft keyboard's height above the bottom of the layout viewport, in px. */
function keyboardInset(): number {
  const vv = typeof window === "undefined" ? undefined : window.visualViewport;
  return vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
}

/** iOS has no hardware-keyboard flag: a key press with no soft keyboard up can only
 *  come from a physical keyboard (Magic Keyboard, a Mac's keyboard in the simulator).
 *  Cleared once the soft keyboard's inset shows up. */
export function useIOSHardwareKeyboard(enabled: boolean): boolean {
  const [attached, setAttached] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (isHardwareKey(e.key, keyboardInset())) setAttached(true);
    };
    const onResize = () => {
      if (keyboardInset() >= KEYBOARD_INSET_PX) setAttached(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, [enabled]);
  return attached;
}

/** True while the device has a hardware keyboard: Android's TerminalKeyboard.kt sets
 *  `data-hw-keyboard` on <html>; iOS uses the key-press heuristic above. */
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
  const iosHardware = useIOSHardwareKeyboard(useIsIOS());
  return attached || iosHardware;
}
