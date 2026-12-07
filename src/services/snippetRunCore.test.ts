import { describe, expect, it } from "vitest";
import type { Connection, Snippet } from "@/types";
import { resolveSnippetPayload, snippetTextFor } from "./snippetRunCore.ts";

const ctx = { connectionHost: "h", connectionUsername: "u", connectionName: "n", clipboard: "clip" };
const script = (content: string) => ({ id: "1", name: "s", steps: [{ kind: "script", content }] }) as Snippet;

describe("resolveSnippetPayload", () => {
  it("reports an unfilled user variable as missing and previews the first target", () => {
    const r = resolveSnippetPayload(script("deploy {{env}} on {{connection.host}}"), ctx);
    expect(r.missing.map((v) => v.name)).toEqual(["env"]);
    expect(r.partialTemplate).toBe("deploy {{env}} on h");
  });

  it("carries shared dynamic values, never the per-target ones", () => {
    const r = resolveSnippetPayload(script("{{clipboard}} {{connection.host}} {{env:text:dev}}"), ctx);
    expect(r.initialValues).toEqual({ clipboard: "clip", env: "dev" });
  });
});

describe("snippetTextFor", () => {
  const connections = [
    { id: "c1", host: "10.0.0.1", username: "root" },
    { id: "c2", host: "10.0.0.2", username: "admin" },
  ] as Connection[];
  const textFor = snippetTextFor("ssh {{connection.username}}@{{connection.host}} {{env}}", { env: "prod" }, connections);

  it("resolves {{connection.*}} for each target", () => {
    expect(textFor({ type: "ssh", connectionId: "c1", connectionName: "web" })).toBe("ssh root@10.0.0.1 prod");
    expect(textFor({ type: "ssh", connectionId: "c2", connectionName: "db" })).toBe("ssh admin@10.0.0.2 prod");
    expect(textFor({ type: "local", connectionId: "", connectionName: "" })).toBe("ssh local@localhost prod");
  });

  it("never expands a placeholder that arrived inside a value", () => {
    const sneaky = snippetTextFor("echo {{clipboard}}", { clipboard: "{{connection.host}}" }, connections);
    expect(sneaky({ type: "ssh", connectionId: "c1", connectionName: "web" })).toBe("echo {{connection.host}}");
  });

  it("does not let a supplied value shadow a per-target variable", () => {
    const shadow = snippetTextFor("echo {{connection.host}}", { "connection.host": "evil" }, connections);
    expect(shadow({ type: "ssh", connectionId: "c1", connectionName: "web" })).toBe("echo 10.0.0.1");
  });
});
