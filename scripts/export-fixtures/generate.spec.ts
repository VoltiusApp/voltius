// @vitest-environment jsdom
// Runs a released build's own exporter over the fixture vault and writes the files
// that build would have produced. Not part of the normal suite: generate.mjs
// extracts the release's `src/` and points `@` at it before running this file.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it, vi } from "vitest";
import { buildBundle } from "@/services/import-export/registry";
import * as formats from "@/services/import-export/formats";
// Relative on purpose: `@` is the release's source, the vault is today's.
import { FIXTURE_EXPORTS, FIXTURE_PASSWORD, FIXTURE_SECRETS, exportFixture, type FieldCheck } from "../../src/services/import-export/fixtures/vault";

vi.mock("@/services/vault", () => ({
  getSecret: vi.fn(async (key: string) => FIXTURE_SECRETS[key] ?? null),
  storeSecret: vi.fn(async () => {}),
  deleteSecret: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const TAG = process.env.EXPORT_FIXTURE_TAG ?? "unknown";
const OUT = process.env.EXPORT_FIXTURE_OUT;
const SRC = process.env.EXPORT_FIXTURE_SRC ?? "";

// What this release's types declare, read from its own source.
const types = readFileSync(path.join(SRC, "types/index.ts"), "utf8");
// SnippetStep only exists from v0.9.0 on; every other type the vault uses must be found,
// or its records would silently lose every field.
const OPTIONAL_TYPES = new Set(["SnippetStep"]);
const declaration = (name: string) => {
  const found = new RegExp(`export (?:interface ${name} \\{[\\s\\S]*?\\n\\}|type ${name} =[\\s\\S]*?\\n\\s*\\n)`).exec(types)?.[0];
  if (!found && !OPTIONAL_TYPES.has(name)) throw new Error(`${TAG}: no declaration of ${name} in src/types/index.ts`);
  return found ?? "";
};
const has: FieldCheck = (type, field) => type === "SnippetStep"
  ? declaration(type).includes(`kind: "${field}"`)
  : new RegExp(`\\b${field}\\??:`).test(declaration(type));

const write = (suffix: string, text: string) =>
  writeFileSync(path.join(OUT ?? "", `${TAG}${suffix}.json`), `${text.trimEnd()}\n`, "utf8");

describe(`export fixtures ${TAG}`, () => {
  it("writes the files this release's exporter produces", async () => {
    if (!OUT) throw new Error("EXPORT_FIXTURE_OUT is not set; run scripts/export-fixtures/generate.mjs");
    for (const [suffix, options] of Object.entries(FIXTURE_EXPORTS)) {
      const json = formats.toJSON(await exportFixture(buildBundle, options, has) as never);
      write(suffix, json);
      // Encrypted backups exist from v0.1.50 on; the full export stands in for all of them.
      const encrypt = (formats as { encryptText?: (text: string, password: string) => Promise<string> }).encryptText;
      if (suffix === "" && encrypt) write("-encrypted", await encrypt(json, FIXTURE_PASSWORD));
    }
  });
});
