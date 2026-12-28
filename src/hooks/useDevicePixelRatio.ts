import { useCallback, useSyncExternalStore } from "react";

/** Screen pixels per CSS pixel of `view`, kept up to date when the window moves to another screen. */
export function useDevicePixelRatio(view: typeof window): number {
  const subscribe = useCallback((notify: () => void) => {
    let query: MediaQueryList | undefined;
    // The query names one resolution, so every change needs a new one.
    const watch = () => {
      query?.removeEventListener("change", onChange);
      const dpr = view.devicePixelRatio;
      // Safari before 16 only knows the prefixed form.
      query = view.matchMedia?.(`(resolution: ${dpr}dppx), (-webkit-device-pixel-ratio: ${dpr})`);
      query?.addEventListener("change", onChange);
    };
    const onChange = () => {
      watch();
      notify();
    };
    watch();
    // A rounded ratio never matches its own query, but most moves resize the window too.
    view.addEventListener("resize", onChange);
    return () => {
      query?.removeEventListener("change", onChange);
      view.removeEventListener("resize", onChange);
    };
  }, [view]);
  return useSyncExternalStore(subscribe, () => view.devicePixelRatio || 1);
}
