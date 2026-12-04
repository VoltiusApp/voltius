// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const loadSchema = vi.hoisted(() => vi.fn());
vi.mock("@/stores/databaseStore", () => ({ useDatabaseStore: (sel: (s: unknown) => unknown) => sel({ loadSchema }) }));

import { useLoadSchemas } from "./useLoadSchemas";

test("loads each database while connected, again on reconnect or a new set", () => {
  const hook = renderHook(({ connected, databases }) => useLoadSchemas("s1", connected, databases), {
    initialProps: { connected: false, databases: [null, "a"] as (string | null)[] },
  });
  expect(loadSchema).not.toHaveBeenCalled();
  hook.rerender({ connected: true, databases: [null, "a"] });
  expect(loadSchema.mock.calls).toEqual([["s1", null], ["s1", "a"]]);

  loadSchema.mockClear();
  hook.rerender({ connected: true, databases: [null, "a"] });
  expect(loadSchema).not.toHaveBeenCalled();
  hook.rerender({ connected: true, databases: ["b"] });
  expect(loadSchema.mock.calls).toEqual([["s1", "b"]]);

  loadSchema.mockClear();
  hook.rerender({ connected: false, databases: ["b"] });
  hook.rerender({ connected: true, databases: ["b"] });
  expect(loadSchema.mock.calls).toEqual([["s1", "b"]]);
});
