// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ mobile: false, toast: vi.fn() }));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));
vi.mock("@/utils/platform", async (original) => ({ ...(await original<object>()), isMobileShell: () => h.mobile }));

import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useUIStore } from "@/stores/uiStore";
import { openPasswordPicker } from "./openPasswordPicker";

const opened = () => [useUIStore.getState().passwordPickerFor, useMobileNavStore.getState().sheet];
const session = (type: string, status = "connected") =>
  useSessionStore.setState({ sessions: [{ id: "s1", type, status, connectionId: "c1", connectionName: "web" }] as never });

beforeEach(() => {
  h.toast.mockClear();
  h.mobile = false;
  useUIStore.setState({ passwordPickerFor: null });
  useMobileNavStore.setState({ sheet: null });
  session("ssh");
});

test("opens the list over the terminal on a computer and the sheet on a phone", () => {
  openPasswordPicker("s1");
  expect(opened()).toEqual(["s1", null]);
  useUIStore.setState({ passwordPickerFor: null });
  h.mobile = true;
  openPasswordPicker("s1");
  expect(opened()).toEqual([null, { kind: "passwords", sessionId: "s1" }]);
});

test("says why it does not open on someone else's or a disconnected terminal", () => {
  session("multiplayer");
  openPasswordPicker("s1");
  session("ssh", "disconnected");
  openPasswordPicker("s1");
  expect(opened()).toEqual([null, null]);
  expect(h.toast).toHaveBeenCalledTimes(2);
});
