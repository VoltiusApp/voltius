// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Connection } from "@/types";

vi.mock("@/services/teamVaultSecrets", () => ({ resolveTeamIdForVaultId: (id: string) => (id === "team-vault" ? "team-1" : null) }));
vi.mock("./LoginScriptsPanel", () => ({ default: () => null }));

import { decodeLoginSecrets } from "@/services/loginSecrets";
import { useLoginScriptsField } from "./loginScriptsField";

const host = { id: "c1", login_scripts: ["a", "b"].map((id) => ({ id, expect: "assword:", send: "", source: "secret" })) } as unknown as Connection;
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

test("an untouched form saves nothing", () => {
  const { result } = renderHook(() => useLoginScriptsField(host, "personal"));
  act(() => result.current.loadSecrets(stored));
  expect(result.current.editedSecrets("ok")).toBeNull();
});
