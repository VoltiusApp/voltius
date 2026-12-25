/** Known at module load, unlike `getPlatformSync`. Also true on iPhone and iPad. */
export const MAC_WEBVIEW = typeof navigator !== "undefined" && /Mac/.test(navigator.userAgent);
