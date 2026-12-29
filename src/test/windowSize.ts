/** Pins the window width and the screen behind it (an iPad by default); jsdom's own screen is 0 x 0. */
export function pinWindow(innerWidth: number, screen: { width: number; height: number } = { width: 1024, height: 1366 }) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
  for (const side of ["width", "height"] as const) {
    Object.defineProperty(window.screen, side, { configurable: true, value: screen[side] });
  }
}

/** An iPhone turned sideways: as wide as a tablet, but only a phone's height. */
export const PHONE_LANDSCAPE = { width: 844, height: 390 };
