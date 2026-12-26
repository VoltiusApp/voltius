// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({
  sessionEnded: vi.fn(async () => {}),
  closeSession: vi.fn(async () => {}),
  session: { id: "s1", type: "ssh", status: "connected", persist: true },
}));

vi.mock("./sessionStore", () => ({
  useSessionStore: { getState: () => ({ sessions: [h.session] }) },
  connectionForSession: () => undefined,
}));
vi.mock("@/services/closeSession", () => ({ closeSession: h.closeSession }));
vi.mock("@/services/crossDeviceSessions", () => ({ sessionEnded: h.sessionEnded }));
vi.mock("@/services/serialAutoReconnect", () => ({ serialAutoReconnectEnabled: () => true }));
vi.mock("@/lib/networkSignals", () => ({ onForeground: () => () => {}, onNetworkBack: () => () => {} }));
vi.mock("@/services/authPrompt", () => ({ inBackground: (_id: string, fn: () => unknown) => fn() }));

import { sessionClosed } from "./reconnectBackoff";
import { otherDeviceListsSession, useCrossDeviceSessionsStore } from "./crossDeviceSessionsStore";

describe("sessionClosed", () => {
  beforeEach(() => {
    localStorage.clear();
    h.sessionEnded.mockClear();
    h.closeSession.mockClear();
    useCrossDeviceSessionsStore.setState({ manifests: {}, opens: {}, tombstones: {} });
  });

  test("typing exit tombstones the session closed even when another device lists it", async () => {
    localStorage.setItem("voltius.device_id", "me");
    useCrossDeviceSessionsStore.setState({
      manifests: {
        other: { deviceId: "other", updatedAt: "2026-01-01", sessions: [{ id: "s1" }] } as never,
      },
    });
    expect(otherDeviceListsSession("s1")).toBe(true);

    sessionClosed("ssh", "s1", true);

    await vi.waitFor(() => expect(h.sessionEnded).toHaveBeenCalledWith("s1", "closed"));
    expect(h.closeSession).toHaveBeenCalledWith("s1");
  });
});
