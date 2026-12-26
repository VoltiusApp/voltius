import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createOrUpdate, useCreateOnce } from "./useCreateOnce";

afterEach(cleanup);

type Item = { id: string };

function setup() {
  const pending: { resolve: (item: Item) => void; reject: (e: Error) => void }[] = [];
  const create = vi.fn((_: string) => new Promise<Item>((resolve, reject) => { pending.push({ resolve, reject }); }));
  const update = vi.fn(async (_id: string, _data: string) => {});
  const show = vi.fn();
  const hook = renderHook(({ session }: { session: string }) => useCreateOnce<Item>(session, show), { initialProps: { session: "new-1" } });
  const save = (data: string) => hook.result.current(null, createOrUpdate(data, create, update));
  return { pending, create, update, show, save, ...hook };
}

test("an edit saved while the create still runs updates the created item", async () => {
  const { pending, create, update, show, save } = setup();
  const first = save("a");
  const second = save("ab");
  expect(create).toHaveBeenCalledTimes(1);

  await act(async () => { pending[0].resolve({ id: "k1" }); await Promise.all([first, second]); });
  expect(create).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith("k1", "ab");
  expect(show).toHaveBeenCalledTimes(1);
});

test("a form closed during the create still updates its own item and is not shown again", async () => {
  const { pending, create, update, show, save, rerender } = setup();
  const first = save("a");
  const last = save("ab");
  rerender({ session: "" });

  await act(async () => { pending[0].resolve({ id: "k1" }); await Promise.all([first, last]); });
  expect(create).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith("k1", "ab");
  expect(show).not.toHaveBeenCalled();
});

test("the next new form creates its own item", async () => {
  const { pending, create, save, rerender } = setup();
  const first = save("a");
  await act(async () => { pending[0].resolve({ id: "k1" }); await first; });

  rerender({ session: "new-2" });
  const second = save("b");
  await act(async () => { pending[1].resolve({ id: "k2" }); await second; });
  expect(create).toHaveBeenCalledTimes(2);
});

test("a waiting save creates the item when the first create failed", async () => {
  const { pending, create, update, save } = setup();
  const first = save("a").catch(() => "failed");
  const second = save("ab");

  await act(async () => { pending[0].reject(new Error("offline")); expect(await first).toBe("failed"); });
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  await act(async () => { pending[1].resolve({ id: "k1" }); await second; });
  expect(create).toHaveBeenLastCalledWith("ab");
  expect(update).not.toHaveBeenCalled();
});
