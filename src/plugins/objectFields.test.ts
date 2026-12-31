import { expect, it } from "vitest";
import { z } from "zod";
import { camelKeys, exposed, hidden, narrowed, objectFields, objectTable, snakeKeys } from "./objectFields";

interface Form { name: string; note?: string; saved?: { ids: string[]; quiet?: boolean }; internal?: string }
const saved = z.object({ ids: z.array(z.string()), quiet: z.boolean().optional() });
const fields = objectFields<Form>()({ name: z.string(), note: z.string(), saved, internal: hidden("test") });
const table = objectTable<Form>()({ fields, required: ["name"], clearable: ["note"], defaults: { name: "new" } });
const base = { id: "1", name: "a", note: "n", internal: "keep" };

// Checked by tsc: each @ts-expect-error fails the build if the mistake goes through.
it("does not compile when a field or part of one is left out", () => {
  // @ts-expect-error `internal` is not listed
  objectFields<Form>()({ name: z.string(), note: z.string(), saved });
  // @ts-expect-error `saved.quiet` is missing
  objectFields<Form>()({ name: z.string(), note: z.string(), saved: z.object({ ids: z.array(z.string()) }), internal: hidden("test") });
  // @ts-expect-error the enum misses "b"
  objectFields<{ kind: "a" | "b" }>()({ kind: z.enum(["a"]) });
  expect(Object.keys(exposed(objectFields<{ kind: "a" | "b" }>()({ kind: narrowed(z.enum(["a"]), "test") })))).toEqual(["kind"]);
});

it("derives what create and patch accept", () => {
  expect(z.object(table.create).safeParse({}).success).toBe(false);
  expect(z.object(table.patch).parse({ note: null, internal: "x" })).toEqual({ note: null });
  expect(z.object(table.patch).safeParse({ saved: null }).success).toBe(false);
});

it("merges a patch without losing or accepting a hidden field", () => {
  expect(table.merge(base, { name: "b", internal: "x" })).toEqual({ name: "b", note: "n", saved: undefined, internal: "keep" });
  expect(table.merge(base, { note: null, name: null })).toEqual({ name: "a", note: undefined, saved: undefined, internal: "keep" });
  expect(table.merge(null, {})).toEqual({ name: "new" });
});

it("reads every exposed field and no other", () => {
  expect(table.view(base)).toEqual({ id: "1", name: "a", note: "n", saved: undefined, vault_id: "personal", folder_id: null });
});

it("converts between argument and record names", () => {
  expect(camelKeys({ key_id: 1, name: 2 })).toEqual({ keyId: 1, name: 2 });
  expect(snakeKeys({ keyId: 1, name: 2 })).toEqual({ key_id: 1, name: 2 });
});
