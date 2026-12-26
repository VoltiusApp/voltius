import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({
  listeners: {} as Record<string, (e: { payload: unknown }) => void>,
  mobile: false,
  always: undefined as (() => Promise<void>) | undefined,
  forward: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners[name] = cb;
    return () => {};
  }),
}));
vi.mock("@/i18n", () => ({ default: { t: (key: string, o?: { port?: number; count?: number }) => (o ? `${key}:${o.port}:${o.count}` : key) } }));
vi.mock("@/utils/platform", async (orig) => ({ ...(await orig<object>()), useIsMobile: () => h.mobile }));
vi.mock("@/utils/toastHost", () => ({ sessionToastHost: () => ({ connectionId: "c1", name: "dev-box" }) }));
vi.mock("@/hooks/useAlwaysForward", () => ({ useAlwaysForward: () => () => h.always }));
vi.mock("@/services/detectedPorts", () => ({ forwardOrNotify: h.forward }));

import { useNotificationStore } from "@/stores/notificationStore";
import { usePfToastBridge } from "./usePfToastBridge";

const openPorts = vi.fn();
const toasts = () => useNotificationStore.getState().toasts;
const ask = (session_id: string, ...ports: number[]) => act(() => h.listeners["pf-ports-ask"]({ payload: { session_id, ports } }));

beforeEach(() => {
  h.mobile = false;
  h.always = undefined;
  useNotificationStore.setState({ toasts: [] });
  vi.clearAllMocks();
});
afterEach(cleanup);

test("one port offers to forward it and closes once answered", () => {
  renderHook(() => usePfToastBridge(openPorts));
  ask("s1", 3000);
  expect(toasts()).toHaveLength(1);
  expect(toasts()[0].message).toBe("terminal.ports.toast.detectedOne:3000:1");
  expect(toasts()[0].secondaryAction).toBeUndefined();
  act(() => toasts()[0].action!.onClick());
  expect(h.forward).toHaveBeenCalledWith("s1", 3000);
  expect(toasts()).toHaveLength(0);
});

test("more ports on the same host join its toast; another host gets its own", () => {
  renderHook(() => usePfToastBridge(openPorts));
  ask("s1", 3000);
  ask("s1", 5173);
  ask("s2", 8080);
  expect(toasts().map((toast) => toast.message).sort()).toEqual([
    "terminal.ports.toast.detectedMany:3000:2",
    "terminal.ports.toast.detectedOne:8080:1",
  ]);
  const many = toasts().find((toast) => toast.message.includes("detectedMany"))!;
  act(() => many.action!.onClick());
  expect(openPorts).toHaveBeenCalled();
  expect(h.forward).not.toHaveBeenCalled();
});

test("always is offered where the host can be changed", () => {
  h.always = vi.fn(async () => {});
  renderHook(() => usePfToastBridge(openPorts));
  ask("s1", 3000);
  act(() => toasts()[0].secondaryAction!.onClick());
  expect(h.always).toHaveBeenCalled();
});

test("on a phone the text names the host", () => {
  h.mobile = true;
  renderHook(() => usePfToastBridge(openPorts));
  ask("s1", 3000);
  expect(toasts()[0].message).toBe("terminal.ports.toast.detectedOneOn:3000:1");
});
