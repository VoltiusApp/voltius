import { test, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/account", () => ({ getAppLock: async () => null, setAppLock: async () => {} }));

import { NotificationToastContainer } from "./NotificationToastContainer";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  useNotificationStore.setState({ toasts: [] });
  vi.useRealTimers();
});

const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

function show() {
  render(<NotificationToastContainer />);
  let id = "";
  act(() => {
    id = useNotificationStore.getState().addToast({ source: APP_SOURCE, type: "toast", message: "one port", severity: "info", duration: 8000 });
  });
  return (patch: { message: string; duration?: number }) => act(() => useNotificationStore.getState().updateToast(id, patch));
}

test("an update that sets the duration restarts the countdown", () => {
  const update = show();
  pass(7500);
  update({ message: "two ports", duration: 8000 });
  pass(7500);
  expect(screen.getByText("two ports")).toBeTruthy();
  pass(1000);
  expect(screen.queryByText("two ports")).toBeNull();
});

test("any other update leaves the countdown running", () => {
  const update = show();
  pass(7500);
  update({ message: "still one port" });
  pass(1000);
  expect(screen.queryByText("still one port")).toBeNull();
});
