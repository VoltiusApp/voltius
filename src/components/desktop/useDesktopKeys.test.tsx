import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useUIStore } from "@/stores/uiStore";
import { useModifierLatchStore } from "@/stores/modifierLatchStore";
import { initialLatch } from "@/stores/modifierLatchCore";
import type { DesktopInput } from "@/services/remoteDesktop";

const h = vi.hoisted(() => ({
  desk: { state: { info: {}, viewOnly: false }, input: vi.fn() },
  terminalKey: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/services/remoteDesktop", () => ({
  getDesktop: (id: string) => (id === "d1" ? h.desk : undefined),
  subscribeDesktops: () => () => {},
}));
vi.mock("@/services/terminalInput", () => ({ sendSpecialKey: h.terminalKey }));
vi.mock("@/hooks/useTerminal", () => ({ writeToSession: vi.fn() }));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));
vi.mock("@/lib/haptics", () => ({ haptic: () => true }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import MobileExtraKeysRow from "@/components/mobile/MobileExtraKeysRow";
import MobileKeysDrawer from "@/components/mobile/MobileKeysDrawer";
import { useDesktopKeys } from "./useDesktopKeys";
import { CTRL_ALT_DEL, SUPER_TAP } from "./input";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function DesktopKeys() {
  const keys = useDesktopKeys("d1");
  return <><MobileKeysDrawer target={keys} /><MobileExtraKeysRow target={keys} /></>;
}

const at = { touches: [{ clientX: 10, clientY: 10 }], changedTouches: [{ clientX: 10, clientY: 10 }] };
const tap = (el: Element) => { fireEvent.touchStart(el, at); fireEvent.touchEnd(el, at); };
const rowKey = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-mobile-extra-keys] [data-mobile-key="${id}"]`)!;
const drawerKey = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-mobile-drawer-key="${id}"]`)!;
const key = (code: string, k: string, down: boolean): DesktopInput => ({ t: "key", code, key: k, down });
const sent = () => h.desk.input.mock.calls.map(([events]) => events);

beforeEach(() => {
  vi.clearAllMocks();
  h.desk.state.viewOnly = false;
  useUIStore.setState({ terminalKeysDrawerTab: "nav" });
  useModifierLatchStore.setState(initialLatch);
});
afterEach(cleanup);

describe("key row and drawer on a remote desktop", () => {
  test("row keys go to the desktop as key codes, never to a terminal", () => {
    const { container } = render(<DesktopKeys />);
    tap(rowKey(container, "Esc"));
    expect(sent()).toEqual([[key("Escape", "Escape", true), key("Escape", "Escape", false)]]);
    expect(h.terminalKey).not.toHaveBeenCalled();
  });

  test("a latched Ctrl wraps the next key once", () => {
    const { container } = render(<DesktopKeys />);
    tap(rowKey(container, "ctrl"));
    tap(rowKey(container, "Left"));
    expect(sent()[0]).toEqual([
      key("ControlLeft", "Control", true), key("ArrowLeft", "ArrowLeft", true),
      key("ArrowLeft", "ArrowLeft", false), key("ControlLeft", "Control", false),
    ]);
    expect(useModifierLatchStore.getState().ctrl).toBe("off");
  });

  test("the row carries Shift and Win, and Win taps the Super key", () => {
    const { container } = render(<DesktopKeys />);
    expect(rowKey(container, "shift")).toBeTruthy();
    expect(rowKey(container, "/")).toBeNull();
    expect(rowKey(container, "Passwords")).toBeNull();
    tap(rowKey(container, "Win"));
    expect(sent()).toEqual([SUPER_TAP]);
  });

  test("the drawer offers Nav, Fn and System, and System sends Ctrl+Alt+Del", () => {
    useUIStore.setState({ terminalKeysDrawerTab: "edit" });
    const { container } = render(<DesktopKeys />);
    const tabs = [...container.querySelectorAll("[data-mobile-keys-drawer] button")].map((b) => b.textContent);
    expect(tabs).toEqual(expect.arrayContaining(["mobile.keysDrawer.tabs.nav", "mobile.keysDrawer.tabs.fn", "mobile.keysDrawer.tabs.system"]));
    expect(tabs).not.toContain("mobile.keysDrawer.tabs.edit");
    expect(drawerKey(container, "Home")).toBeTruthy();
    fireEvent.click([...container.querySelectorAll("button")].find((b) => b.textContent === "mobile.keysDrawer.tabs.system")!);
    tap(drawerKey(container, "Ctrl+Alt+Del"));
    expect(sent()).toEqual([CTRL_ALT_DEL]);
  });

  test("view only greys the keys and explains instead of sending", () => {
    h.desk.state.viewOnly = true;
    useModifierLatchStore.getState().tap("ctrl");
    const { container } = render(<DesktopKeys />);
    expect(rowKey(container, "Esc").className).toContain("opacity-40");
    tap(rowKey(container, "Esc"));
    expect(h.desk.input).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith("info", "desktop.viewOnlyKeys");
    expect(useModifierLatchStore.getState().ctrl).toBe("armed");
  });
});
