import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginAPI, PluginSession } from "@/plugins/api";
import type { ProxmoxService } from "../services";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({ sessions: {} as Record<string, PluginSession> }));
vi.mock("@voltius/ui", () => ({
  Icon: () => null,
  StatusDot: () => null,
  useT: () => (key: string) => key,
  useSessionById: (_api: unknown, id: string) => mocks.sessions[id],
  MobileScreenHeader: ({ children }: { children?: ReactNode }) => <header>{children}</header>,
  BottomSheet: ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div>,
  ConfirmModal: ({ onConfirm }: { onConfirm: () => void }) => <div role="dialog"><button onClick={onConfirm}>Confirm</button></div>,
}));
import { createMobileProxmoxScreen } from "./MobileProxmoxScreen";

function setup() {
  const session = (id: string): PluginSession => ({ id, connectionId: id, connectionName: id, type: "ssh", status: "connected" });
  mocks.sessions = { a: session("a"), b: session("b") };
  const list = vi.fn<ProxmoxService["list"]>(async (id) => [{ vmid: 101, name: id, status: "running", mem_mb: 0, disk_gb: 0, pid: 0 }]);
  const action = vi.fn(async () => {});
  const remove = vi.fn(async () => {});
  const snaps = vi.fn(async () => [{ name: "saved", timestamp: null, description: "", is_current: false }]);
  const api = {
    connections: { get: vi.fn(async () => ({ distro: "proxmox" })) },
    proxmox: { lxc: { list, action, openShell: vi.fn(), snapshots: { list: snaps, remove, rollback: vi.fn(), create: vi.fn() } } },
    ui: { focusMobileTerminal: vi.fn() },
  } as unknown as PluginAPI;
  const Screen = createMobileProxmoxScreen(api);
  const onBack = vi.fn();
  const rendered = render(<Screen sessionId="a" onBack={onBack} />);
  return { ...rendered, list, action, remove, snaps, switchTo: (id: string) => rendered.rerender(<Screen sessionId={id} onBack={onBack} />) };
}
afterEach(cleanup);

describe("Mobile Proxmox selection lifetime", () => {
  it("dismisses open container actions on another session, even with the same VMID", async () => {
    const { switchTo, action } = setup();
    fireEvent.click(await screen.findByText("a"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    switchTo("b");
    expect(screen.queryByRole("dialog")).toBeNull();
    await screen.findByText("b");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(action).not.toHaveBeenCalled();
  });
  it("dismisses snapshot confirmation and selection when disconnected", async () => {
    const { switchTo, remove, snaps } = setup();
    fireEvent.click(await screen.findByText("a"));
    fireEvent.click(screen.getByText("snapshotsAction"));
    fireEvent.click(await screen.findByText("saved"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    mocks.sessions.a = { ...mocks.sessions.a, status: "disconnected" };
    switchTo("a");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("saved")).toBeNull();
    expect(screen.getByText("sessionNotConnected")).toBeTruthy();
    expect(remove).not.toHaveBeenCalled();
    expect(snaps).toHaveBeenCalledTimes(1);
  });
  it("does not render a previous snapshot confirmation after close and reopen", async () => {
    const { container } = setup();
    fireEvent.click(await screen.findByText("a"));
    fireEvent.click(screen.getByText("snapshotsAction"));
    fireEvent.click(await screen.findByText("saved"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    const back = container.querySelector("header button");
    expect(back).not.toBeNull();
    fireEvent.click(back!);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(await screen.findByText("a"));
    fireEvent.click(screen.getByText("snapshotsAction"));
    await screen.findByText("saved");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
