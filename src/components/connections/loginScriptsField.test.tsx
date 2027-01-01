// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Connection } from "@/types";

vi.mock("@/services/teamVaultSecrets", () => ({ resolveTeamIdForVaultId: (id: string) => (id === "team-vault" ? "team-1" : null) }));
vi.mock("./LoginScriptsPanel", () => ({ default: () => null }));

import { decodeLoginSecrets } from "@/services/loginSecrets";
import { useLoginScriptsField } from "./loginScriptsField";

const host = { id: "c1", login_steps: ["a", "b"].map((id) => ({ id, expect: "assword:", send: "", source: "secret" })) } as unknown as Connection;
const stored = JSON.stringify({ v: 1, values: { a: "one", b: "two" } });

function editA(vaultId: string, load = true) {
  const { result } = renderHook(() => useLoginScriptsField(host, vaultId));
  if (load) act(() => result.current.loadSecrets(stored));
  act(() => result.current.setSecret("a", "new"));
  return result.current;
}

test("an edit keeps the other secrets", () => {
  expect(decodeLoginSecrets(editA("personal").editedSecrets("ok"))).toEqual(new Map([["a", "new"], ["b", "two"]]));
});

test("nothing is saved before the stored secrets were read, or when they can't be", () => {
  expect(editA("personal", false).editedSecrets("ok")).toBeNull();
  expect(editA("personal").editedSecrets("unavailable")).toBeNull();
  expect(editA("personal").editedSecrets("forbidden")).toBeNull();
});

test("nothing is saved to a team vault", () => {
  expect(editA("team-vault").editedSecrets("ok")).toBeNull();
});

test("a sync still changes the secrets not edited here", () => {
  const { result } = renderHook(() => useLoginScriptsField(host, "personal"));
  act(() => result.current.loadSecrets(stored));
  act(() => result.current.setSecret("a", "new"));
  act(() => result.current.loadSecrets(JSON.stringify({ v: 1, values: { a: "theirs", b: "rotated" } })));
  expect(decodeLoginSecrets(result.current.editedSecrets("ok"))).toEqual(new Map([["a", "new"], ["b", "rotated"]]));
});

test("only the edits already saved give way to a sync", async () => {
  const { result } = renderHook(() => useLoginScriptsField(host, "personal"));
  act(() => result.current.loadSecrets(stored));
  act(() => result.current.setSecret("a", "new"));
  let finish!: () => void;
  const saving = result.current.trackSave(result.current.editedSecrets("ok"), new Promise<void>((resolve) => { finish = resolve; }));
  act(() => result.current.setSecret("b", "typed while saving"));
  await act(async () => { finish(); await saving; });
  act(() => result.current.loadSecrets(JSON.stringify({ v: 1, values: { a: "theirs", b: "theirs" } })));
  expect(decodeLoginSecrets(result.current.editedSecrets("ok"))).toEqual(new Map([["a", "theirs"], ["b", "typed while saving"]]));
});

test("an edit typed again after a sync isn't taken for the saved one", async () => {
  const { result } = renderHook(() => useLoginScriptsField(host, "personal"));
  const theirs = (b: string) => JSON.stringify({ v: 1, values: { a: "theirs", b } });
  act(() => result.current.loadSecrets(stored));
  act(() => result.current.setSecret("a", "new"));
  await act(() => result.current.trackSave(result.current.editedSecrets("ok"), undefined));
  act(() => result.current.loadSecrets(theirs("two")));
  act(() => result.current.setSecret("a", "new"));
  act(() => result.current.loadSecrets(theirs("rotated")));
  expect(decodeLoginSecrets(result.current.editedSecrets("ok"))).toEqual(new Map([["a", "new"], ["b", "rotated"]]));
});

test("a slower earlier save doesn't make a later saved edit pending again", async () => {
  const { result } = renderHook(() => useLoginScriptsField(host, "personal"));
  act(() => result.current.loadSecrets(stored));
  act(() => result.current.setSecret("a", "x"));
  let finish!: () => void;
  const first = result.current.trackSave(result.current.editedSecrets("ok"), new Promise<void>((resolve) => { finish = resolve; }));
  act(() => result.current.setSecret("a", "y"));
  await act(() => result.current.trackSave(result.current.editedSecrets("ok"), undefined));
  await act(async () => { finish(); await first; });
  expect(result.current.editedSecrets("ok")).toBeNull();
});

test("an edit whose save failed is kept and saved again", async () => {
  const { result } = renderHook(() => useLoginScriptsField(host, "personal"));
  act(() => result.current.loadSecrets(stored));
  act(() => result.current.setSecret("a", "new"));
  await act(async () => { await result.current.trackSave(result.current.editedSecrets("ok"), Promise.reject(new Error("locked"))).catch(() => {}); });
  act(() => result.current.loadSecrets(JSON.stringify({ v: 1, values: { a: "theirs", b: "two" } })));
  expect(decodeLoginSecrets(result.current.editedSecrets("ok"))).toEqual(new Map([["a", "new"], ["b", "two"]]));
});

test("a stored value from a newer version is left alone", () => {
  const { result } = renderHook(() => useLoginScriptsField(host, "personal"));
  act(() => result.current.loadSecrets('{"v":2}'));
  act(() => result.current.setSecret("a", "new"));
  expect(result.current.secretsReady("ok")).toBe(false);
  expect(result.current.editedSecrets("ok")).toBeNull();
});

test("a host moved out of a team vault saves no secrets until its own were read", () => {
  const inTeam = { ...host, vault_id: "team-vault" };
  const { result, rerender } = renderHook(({ initial, vault }) => useLoginScriptsField(initial, vault), { initialProps: { initial: inTeam, vault: "team-vault" } });
  expect(result.current.secretsKey).toBeNull();
  act(() => result.current.loadSecrets(undefined));
  rerender({ initial: inTeam, vault: "personal" });
  expect(result.current.secretsReady("ok")).toBe(false);
  rerender({ initial: { ...host, vault_id: "personal" }, vault: "personal" });
  expect(result.current.secretsKey).toBe("login_secrets:c1");
  expect(result.current.secretsReady("ok")).toBe(false);
  act(() => result.current.loadSecrets(stored));
  expect(result.current.secrets.get("b")).toBe("two");
  expect(result.current.secretsReady("ok")).toBe(true);
});

test("a host created here can save its secrets at once, and again after its first save", () => {
  const { result, rerender } = renderHook(({ initial }) => useLoginScriptsField(initial, "personal"), { initialProps: { initial: undefined as Connection | undefined } });
  act(() => result.current.setScripts(host.login_steps!));
  act(() => result.current.setSecret("a", "one"));
  const first = result.current.editedSecrets("ok");
  expect(decodeLoginSecrets(first)).toEqual(new Map([["a", "one"]]));
  rerender({ initial: host });
  expect(result.current.editedSecrets("ok")).toBe(first);
});

test("a secret that couldn't be saved with its new host makes the form save again", () => {
  const { result, rerender } = renderHook(({ initial }) => useLoginScriptsField(initial, "personal"), { initialProps: { initial: undefined as Connection | undefined } });
  act(() => result.current.setScripts(host.login_steps!));
  act(() => result.current.setSecret("a", "one"));
  const before = result.current.secrets;
  rerender({ initial: host });
  act(() => result.current.loadSecrets(undefined));
  expect(result.current.secrets).not.toBe(before);
  expect(decodeLoginSecrets(result.current.editedSecrets("ok"))).toEqual(new Map([["a", "one"]]));
});

test("an untouched form saves nothing", () => {
  const { result } = renderHook(() => useLoginScriptsField(host, "personal"));
  act(() => result.current.loadSecrets(stored));
  expect(result.current.editedSecrets("ok")).toBeNull();
});
