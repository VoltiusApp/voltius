// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

import { DesktopToolbar } from "./DesktopToolbar";

const toolbar = (over: Partial<Parameters<typeof DesktopToolbar>[0]> = {}) => {
  const props = {
    compact: false, superKey: true, files: { count: 0, reason: undefined as string | undefined, open: false, onToggle: vi.fn(), tray: <div>tray</div> }, scale: "fit" as const, canResize: false, viewOnly: false, fullscreen: false, keyboardOpen: false,
    onKeyboard: vi.fn(), onScale: vi.fn(), onViewOnly: vi.fn(), onCtrlAltDel: vi.fn(), onSuper: vi.fn(), onFullscreen: vi.fn(), onDisconnect: vi.fn(),
    ...over,
  };
  render(<DesktopToolbar {...props} />);
  return props;
};

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

afterEach(cleanup);

describe("DesktopToolbar", () => {
  test("offers Resize remote only when the server supports it", () => {
    toolbar();
    expect(screen.queryByTitle("desktop.toolbar.scaleRemoteTip")).toBeNull();
    cleanup();
    const props = toolbar({ canResize: true });
    fireEvent.click(screen.getByTitle("desktop.toolbar.scaleRemoteTip"));
    expect(props.onScale).toHaveBeenCalledWith("remote");
  });

  test("scale pills carry short labels on desktop and only icons when compact", () => {
    toolbar({ canResize: true });
    expect(screen.getByTitle("desktop.toolbar.scaleFit").textContent).toBe("desktop.toolbar.scaleFitShort");
    expect(screen.getByTitle("desktop.toolbar.scaleActual").textContent).toBe("1:1");
    expect(screen.getByTitle("desktop.toolbar.scaleRemoteTip").textContent).toBe("desktop.toolbar.scaleRemoteShort");
    cleanup();
    toolbar({ compact: true, canResize: true });
    for (const title of ["desktop.toolbar.scaleFit", "desktop.toolbar.scaleActual", "desktop.toolbar.scaleRemoteTip"]) {
      expect(screen.getByTitle(title).textContent).toBe("");
    }
  });

  test("view only greys out the key buttons and toggles back off", () => {
    const props = toolbar({ viewOnly: true });
    expect(screen.getByTitle("desktop.toolbar.ctrlAltDelTip")).toHaveProperty("disabled", true);
    expect(screen.getByTitle("desktop.toolbar.superKeyTip")).toHaveProperty("disabled", true);
    const toggle = screen.getByTitle("desktop.toolbar.viewOnlyTip");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(props.onViewOnly).toHaveBeenCalledWith(false);
  });

  test("the soft keyboard button is phone-only and shows its state; Super follows superKey", () => {
    toolbar();
    expect(screen.queryByTitle("desktop.toolbar.keyboardTip")).toBeNull();
    expect(screen.getByTitle("desktop.toolbar.superKeyTip")).toBeTruthy();
    cleanup();
    const props = toolbar({ compact: true, superKey: false, keyboardOpen: true });
    expect(screen.queryByTitle("desktop.toolbar.superKeyTip")).toBeNull();
    const button = screen.getByTitle("desktop.toolbar.keyboardTip");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(props.onKeyboard).toHaveBeenCalled();
  });

  test("the Files button shows the copied count and toggles the tray", () => {
    const onToggle = vi.fn();
    toolbar({ files: { count: 3, reason: undefined, open: false, onToggle, tray: <div>tray</div> } });
    const button = screen.getByTitle("desktop.toolbar.filesTip");
    expect(button.textContent).toContain("3");
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalled();
    expect(screen.queryByText("tray")).toBeNull();
    cleanup();
    toolbar({ files: { count: 3, reason: undefined, open: true, onToggle, tray: <div>tray</div> } });
    expect(screen.getByText("tray")).toBeTruthy();
  });

  test("the Files button is greyed with the reason as its title", () => {
    toolbar({ files: { count: 0, reason: "VNC has no file transfer", open: false, onToggle: vi.fn(), tray: null } });
    const button = screen.getByTitle("VNC has no file transfer");
    expect(button).toHaveProperty("disabled", true);
    expect(button.textContent).not.toMatch(/\d/);
  });

  test("the phone toolbar scrolls sideways instead of clipping Disconnect", () => {
    toolbar();
    const bar = () => screen.getByTitle("desktop.toolbar.ctrlAltDelTip").parentElement!;
    expect(bar().className).not.toContain("overflow-x-auto");
    expect(bar().className).toContain("gap-2");
    cleanup();
    toolbar({ compact: true, canResize: true });
    expect(bar().className).toContain("overflow-x-auto");
    expect(bar().className).toContain("scrollbar-none");
    expect(bar().className).toContain("gap-1.5");
    expect(bar().contains(screen.getByTitle("common.action.disconnect"))).toBe(true);
  });

  test("phones get an icon-only Files button with its badge, greyed with the reason when unavailable", () => {
    toolbar({ compact: true, files: { count: 2, reason: "This server doesn't allow file copy", open: false, onToggle: vi.fn(), tray: null } });
    const greyed = screen.getByTitle("This server doesn't allow file copy");
    expect(greyed).toHaveProperty("disabled", true);
    expect(greyed.hasAttribute("data-greyed-reason")).toBe(true);
    cleanup();
    const onToggle = vi.fn();
    toolbar({ compact: true, files: { count: 2, reason: undefined, open: false, onToggle, tray: null } });
    const button = screen.getByTitle("desktop.toolbar.filesTip");
    expect(button.hasAttribute("data-greyed-reason")).toBe(false);
    expect(button.textContent).toBe("2");
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalled();
  });
});
