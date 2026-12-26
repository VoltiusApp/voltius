// @vitest-environment jsdom
import { test, expect, vi, beforeEach } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ getSecret: vi.fn(), can: vi.fn(() => true) }));

vi.mock("@/services/vault", () => ({ getSecret: h.getSecret }));
vi.mock("@/hooks/usePermission", () => ({ usePermissions: () => h.can }));
vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));

import { useStoredSecrets } from "./useStoredSecrets";
import { VaultUnreadableError } from "@/services/vaultErrors";
import { useSecretsRevisionStore } from "@/stores/secretsRevisionStore";

beforeEach(() => {
  cleanup();
  h.getSecret.mockReset();
  h.can.mockReset().mockReturnValue(true);
});

const load = (keys: Record<string, string | null>, apply: (v: Partial<Record<string, string>>) => void) =>
  renderHook(() => useStoredSecrets("c1", "team-1", keys, apply));

test("applies the secrets it could read and reports the vault as available", async () => {
  h.getSecret.mockImplementation(async (k: string) => (k === "password:c1" ? "hunter2" : null));
  const apply = vi.fn();

  const { result } = load({ password: "password:c1", passphrase: "passphrase:c1" }, apply);

  await waitFor(() => expect(apply).toHaveBeenCalled());
  expect(apply).toHaveBeenCalledWith({ password: "hunter2" });
  expect(result.current).toBe("ok");
});

test("a sync clears a removed secret, brings a changed one, and stays quiet otherwise", async () => {
  const stored: Record<string, string | null> = { "password:c1": "old", "passphrase:c1": "pp" };
  h.getSecret.mockImplementation(async (k: string) => stored[k]);
  const apply = vi.fn();
  const sync = async (reads: number) => {
    act(() => useSecretsRevisionStore.getState().bump());
    await waitFor(() => expect(h.getSecret).toHaveBeenCalledTimes(reads));
    await act(async () => {});
  };
  load({ password: "password:c1", passphrase: "passphrase:c1" }, apply);
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

  await sync(4);
  expect(apply).toHaveBeenCalledTimes(1);

  stored["password:c1"] = "new";
  stored["passphrase:c1"] = null;
  await sync(6);
  expect(apply).toHaveBeenLastCalledWith({ password: "new", passphrase: "" });
});

test("a vault that cannot be read during a sync clears nothing", async () => {
  h.getSecret.mockResolvedValueOnce("hunter2").mockRejectedValue(new VaultUnreadableError());
  const apply = vi.fn();
  const { result } = load({ password: "password:c1" }, apply);
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

  act(() => useSecretsRevisionStore.getState().bump());
  await waitFor(() => expect(result.current).toBe("unavailable"));
  expect(apply).toHaveBeenCalledTimes(1);
});

// A secret that was never stored is not a vault failure: the field is genuinely
// empty and the form must not cry wolf.
test("a missing secret is not reported as a vault failure", async () => {
  h.getSecret.mockResolvedValue(null);
  const apply = vi.fn();

  const { result } = load({ password: "password:c1" }, apply);

  await waitFor(() => expect(apply).toHaveBeenCalledWith({}));
  expect(result.current).toBe("ok");
});

// The empty field looks identical to "nothing stored", so a user types a guess
// over a password the app is holding but cannot read.
test("an unreadable vault is reported so the form can say so", async () => {
  h.getSecret.mockImplementation(async () => {
    throw new VaultUnreadableError();
  });
  const apply = vi.fn();

  const { result } = load({ password: "password:c1" }, apply);

  await waitFor(() => expect(result.current).toBe("unavailable"));
  expect(apply).toHaveBeenCalledWith({});
});

test("skips fields with no secret key and does not touch the vault for them", async () => {
  h.getSecret.mockResolvedValue(null);
  const apply = vi.fn();

  load({ password: "password:c1", privateKey: null }, apply);

  await waitFor(() => expect(apply).toHaveBeenCalled());
  expect(h.getSecret).toHaveBeenCalledTimes(1);
  expect(h.getSecret).toHaveBeenCalledWith("password:c1");
});

test("reads nothing when there is no object to edit", async () => {
  const apply = vi.fn();
  renderHook(() => useStoredSecrets(undefined, "team-1", { password: "password:c1" }, apply));

  await new Promise((r) => setTimeout(r, 0));
  expect(h.getSecret).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
});

// A connect-only member holds the credential in their keychain so they can use
// it, but VIEW_SECRETS is what allows reading it back. Loading it into an
// editable field would hand them the plaintext (issue #190).
test("a role without VIEW_SECRETS never reads the plaintext", async () => {
  h.can.mockReturnValue(false);
  h.getSecret.mockResolvedValue("hunter2");
  const apply = vi.fn();

  const { result } = load({ password: "password:c1" }, apply);

  await new Promise((r) => setTimeout(r, 0));
  expect(result.current).toBe("forbidden");
  expect(h.getSecret).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
});

test("checks VIEW_SECRETS against the object's own vault", async () => {
  h.getSecret.mockResolvedValue(null);
  const apply = vi.fn();

  load({ password: "password:c1" }, apply);

  await waitFor(() => expect(apply).toHaveBeenCalled());
  expect(h.can).toHaveBeenCalledWith("VIEW_SECRETS", "team-1", "c1");
});
