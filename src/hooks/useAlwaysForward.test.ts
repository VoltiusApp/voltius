// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { Connection, TerminalSession } from "@/types";

vi.mock("@/hooks/usePermission", () => ({ usePermissions: () => () => true }));
vi.mock("@/lib/invoke", () => ({ invoke: vi.fn(async () => undefined) }));

import { useConnectionStore } from "@/stores/connectionStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useAlwaysForward } from "./useAlwaysForward";

const host = { id: "c1", name: "dev-box", vault_id: "personal" } as Connection;
const always = () => renderHook(() => useAlwaysForward()).result.current("s1");

beforeEach(() => {
  useSessionStore.setState({ sessions: [{ id: "s1", connectionId: "c1", connectionName: "dev-box", status: "connected", type: "ssh" } as TerminalSession] });
});
afterEach(() => {
  cleanup();
  useSessionStore.setState({ sessions: [] });
});

test("offered on the user's own host", () => {
  useConnectionStore.setState({ connections: [host], teamConnections: {} });
  expect(always()).toBeTypeOf("function");
});

test("not offered on a team host, where it would change everyone's", () => {
  useConnectionStore.setState({ connections: [], teamConnections: { t1: [host] } });
  expect(always()).toBeUndefined();
});
