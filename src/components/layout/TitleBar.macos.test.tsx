import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Layout } from "./authParts";
import TitleBar from "./TitleBar";

const h = vi.hoisted(() => ({ platform: "macos", fullscreen: false, resized: () => {} }));
vi.mock("@/utils/platform", async (original) => ({
  ...(await original<typeof import("@/utils/platform")>()),
  usePlatform: () => h.platform,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFullscreen: async () => h.fullscreen,
    onResized: async (cb: () => void) => { h.resized = cb; return () => {}; },
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));

beforeEach(() => { Object.assign(h, { platform: "macos", fullscreen: false }); });
afterEach(cleanup);

it("leaves room for the native buttons and draws none of its own on macOS", async () => {
  await act(async () => { render(<TitleBar />); });
  expect(screen.getByTestId("traffic-light-gap")).toBeTruthy();
  expect(screen.queryByTitle("layout.titleBar.close")).toBeNull();
});

it("closes the gap while macOS hides the buttons in fullscreen", async () => {
  await act(async () => { render(<TitleBar />); });
  h.fullscreen = true;
  await act(async () => { h.resized(); });
  expect(screen.queryByTestId("traffic-light-gap")).toBeNull();
  h.fullscreen = false;
  await act(async () => { h.resized(); });
  expect(screen.getByTestId("traffic-light-gap")).toBeTruthy();
});

it("keeps its own buttons on other systems", async () => {
  h.platform = "windows";
  await act(async () => { render(<TitleBar />); });
  expect(screen.queryByTestId("traffic-light-gap")).toBeNull();
  expect(screen.getByTitle("layout.titleBar.close")).toBeTruthy();
});

it("moves the sign-in back link clear of the native buttons", async () => {
  await act(async () => { render(<Layout onBack={() => {}}>form</Layout>); });
  expect(screen.getByRole("button", { name: "layout.auth.back" }).className).toContain("left-[calc(100px");
  expect(screen.queryByTitle("layout.titleBar.close")).toBeNull();
});
