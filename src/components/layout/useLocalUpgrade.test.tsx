// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  state: "sealed" as string,
  readable: true,
  mode: "local" as string | null,
}));

vi.mock("@/services/account", () => ({
  getAccountMode: async () => h.mode,
  linkToCloud: vi.fn(),
  setMasterPassword: vi.fn(),
  signInToCloud: vi.fn(),
}));
vi.mock("@/services/lanSync", () => ({ leaveLanGroup: vi.fn(), startSessionSync: vi.fn() }));
vi.mock("@/services/sync", () => ({ syncOnLogin: vi.fn(), syncOnLoginReplace: vi.fn() }));
vi.mock("@/services/twoFactorProof", () => ({ afterSecondFactor: vi.fn() }));
vi.mock("@/services/vaultSecret", () => ({ secretState: async () => h.state }));
vi.mock("@/services/vaultBinding", () => ({ canReadPasswordWithSystemAuth: async () => h.readable }));
vi.mock("@/stores/subscriptionStore", () => ({
  useSubscriptionStore: (sel: (s: unknown) => unknown) => sel({ load: vi.fn() }),
}));

import { useLocalUpgrade } from "./useLocalUpgrade";

beforeEach(() => {
  h.state = "sealed";
  h.readable = true;
  h.mode = "local";
});

const modeOnceReady = async () => {
  const { result } = renderHook(() => useLocalUpgrade(true));
  await waitFor(() => expect(result.current.ready).toBe(true));
  return result.current.passwordMode;
};

test("a sealed password Hello can read needs no typing", async () => {
  expect(await modeOnceReady()).toBe("none");
});

test("a sealed password the TPM policy refuses asks for the current password", async () => {
  h.readable = false;
  expect(await modeOnceReady()).toBe("current");
});

test("a plain password needs no typing even without system authentication", async () => {
  h.state = "plain";
  h.readable = false;
  expect(await modeOnceReady()).toBe("none");
});

test("no stored password asks for the current one", async () => {
  h.state = "none";
  expect(await modeOnceReady()).toBe("current");
});
