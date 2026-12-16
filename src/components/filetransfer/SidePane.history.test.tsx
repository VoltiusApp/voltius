import { test, expect, vi, beforeEach } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

type PaneProps = { cwd: string; canBack: boolean; canForward: boolean; onBack: () => void; onNavigate: (p: string) => void };
const h = vi.hoisted(() => ({ pane: null as PaneProps | null }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/utils/icons", () => ({
  getConnectionIcon: () => "lucide:server",
  getConnectionIconColor: () => "#fff",
  deviceIcon: () => "lucide:monitor",
  DEVICE_TILE_BASE: "#000",
}));
vi.mock("@/components/shared/AvatarTile", () => ({
  AvatarTile: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/shared/HostPickerPanel", () => ({ HostPickerPanel: () => null }));
vi.mock("@/components/shared/ToolbarViewControls", () => ({ FilterInput: () => null }));
vi.mock("./FilePane", () => ({
  FilePane: (p: PaneProps) => {
    h.pane = p;
    return null;
  },
  IconBtn: () => null,
}));
vi.mock("@/stores/hostPingStore", () => ({ useHostPingStore: () => undefined }));
vi.mock("@/stores/toggleSettingsStore", () => ({ useToggle: () => [false] }));
vi.mock("@/components/terminal/connection-overlay", () => ({
  default: () => null,
  getSftpSteps: () => [],
  getDeviceSteps: () => [],
}));

import { SidePane } from "./SidePane";
import type { HostChoice, SidePhase } from "./SFTPTypes";

const host = { kind: "remote", connection: { id: "c1", name: "srv", host: "h", port: 22, username: "u" } } as unknown as HostChoice;
const onNavigate = vi.fn();
const at = (cwd: string): SidePhase => ({ tag: "connected", sftpId: "s1", cwd, home: "/home/u", selected: [] });
const pane = (phase: SidePhase) => (
  <SidePane
    host={host} phase={phase} refreshTick={0} side="left"
    onPick={vi.fn()} onNavigate={onNavigate} onSelect={vi.fn()} onRefresh={vi.fn()} onChangeHost={vi.fn()} onDropFiles={vi.fn()}
  />
);

beforeEach(() => {
  cleanup();
  onNavigate.mockClear();
  h.pane = null;
});

test("a folder set from outside the pane can be stepped back from", () => {
  const view = render(pane(at("/home/u")));
  expect(h.pane!.canBack).toBe(false);

  view.rerender(pane(at("/srv/app")));
  expect(h.pane!.canBack).toBe(true);

  act(() => h.pane!.onBack());
  expect(onNavigate).toHaveBeenCalledWith("/home/u");
});

test("the pane's own navigation is recorded once", () => {
  const view = render(pane(at("/home/u")));
  act(() => h.pane!.onNavigate("/srv"));
  view.rerender(pane(at("/srv")));

  act(() => h.pane!.onBack());
  view.rerender(pane(at("/home/u")));

  expect(h.pane!.canBack).toBe(false);
  expect(h.pane!.canForward).toBe(true);
});
