// Import before the shortcut store: its defaults read the user agent at load.
Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)", configurable: true });
