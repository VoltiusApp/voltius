import { MobileTabButtons } from "./MobileTabButtons";

/**
 * Wide navigation (iPad, Android tablet): the bottom tab bar stood up as a Material 3 rail,
 * always visible, so the terminal does not hide it the way it hides the bottom bar. It
 * scrolls when the window is lower than its tabs (a keyboard is up, or a split screen).
 */
export default function NavigationRail() {
  return (
    <nav
      data-mobile-rail
      className="shrink-0 flex flex-col pt-3 gap-1 overflow-y-auto scrollbar-none"
      style={{
        width: 88,
        paddingBottom: "calc(0.75rem + var(--vt-safe-bottom))",
        background: "var(--t-bg-chrome)",
        borderRight: "1px solid var(--t-border)",
      }}
    >
      <MobileTabButtons className="shrink-0 w-full py-2" />
    </nav>
  );
}
