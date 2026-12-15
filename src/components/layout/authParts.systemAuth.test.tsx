// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("./LogoBadge", () => ({ default: () => null }));
vi.mock("@/utils/platform", async () => ({
  ...(await vi.importActual<typeof import("@/utils/platform")>("@/utils/platform")),
  usePlatform: () => "windows",
}));

import { SystemAuthButton } from "./authParts";
import type { SystemAuthPrompt } from "@/hooks/useSystemAuthPrompt";

afterEach(cleanup);

const auth = (outcome: SystemAuthPrompt["outcome"]): SystemAuthPrompt =>
  ({ available: true, checked: true, busy: false, outcome, prompt: vi.fn() });

test("a Hello key the team policy refuses explains itself and stops offering the prompt", () => {
  render(<SystemAuthButton auth={auth("not-hardware")} />);
  expect(screen.getByText("layout.appLock.tpmRequired")).toBeTruthy();
  expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
});

test("other outcomes keep the button usable", () => {
  render(<SystemAuthButton auth={auth("failed")} />);
  expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByText("layout.appLock.tpmRequired")).toBeNull();
});

test("the refused Hello button keeps its normal label instead of offering to try again", () => {
  render(<SystemAuthButton auth={auth("not-hardware")} />);
  expect(screen.getByText("layout.appLock.unlockWith")).toBeTruthy();
  expect(screen.queryByText("layout.appLock.tryAgain")).toBeNull();
});
