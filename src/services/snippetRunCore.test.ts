import { describe, expect, it, vi } from "vitest";
import type { Connection, Snippet } from "@/types";
import { useTerminalCwdStore } from "@/stores/terminalCwdStore";

vi.mock("@/hooks/useTerminal", () => ({ readTerminalSelection: (id: string) => `sel-${id}` }));
vi.mock("@/utils/clipboard", () => ({ readClipboard: vi.fn(async () => "clip") }));

import { resolveSnippetPayload, sharedInputsFor, snippetTextFor, targetContext } from "./snippetRunCore.ts";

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
    { id: "c1", host: "10.0.0.1", username: "root", port: 22, distro: "debian" },
    { id: "c2", host: "10.0.0.2", username: "admin", port: 2222, distro: "alpine" },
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

  it("does not send a host name with shell syntax", () => {
    const named = snippetTextFor("echo {{connection.name}}", {}, connections);
    expect(named({ type: "ssh", connectionId: "c1", connectionName: "web;id" })).toEqual({ unknown: ["connection.name"] });
  });

  it("does not let a supplied value shadow a per-target variable", () => {
    const shadow = snippetTextFor("echo {{connection.host}}", { "connection.host": "evil" }, connections);
    expect(shadow({ type: "ssh", connectionId: "c1", connectionName: "web" })).toBe("echo 10.0.0.1");
  });
});

describe("new built-in variables", () => {
  const connections = [
    { id: "c1", host: "a", username: "u", port: 22, distro: "debian" },
    { id: "c2", host: "b", username: "u", port: 2222, distro: "alpine" },
  ] as Connection[];

  it("resolves port, OS and working directory for each target", () => {
    useTerminalCwdStore.getState().setCwd("s1", "/srv/app");
    const textFor = snippetTextFor("{{connection.port}} {{connection.os}} {{terminal.cwd}}", {}, connections);
    expect(textFor({ id: "s1", type: "ssh", connectionId: "c1", connectionName: "a" })).toBe("22 debian /srv/app");
    expect(textFor({ id: "s2", type: "ssh", connectionId: "c2", connectionName: "b" })).toEqual({ unknown: ["terminal.cwd"] });
  });

  it("never sends a command with a required value left blank", () => {
    const textFor = snippetTextFor("rm -rf {{terminal.cwd}}/build", {}, connections);
    expect(textFor({ id: "none", type: "ssh", connectionId: "c1", connectionName: "a" })).toEqual({ unknown: ["terminal.cwd"] });
    expect(snippetTextFor("cat {{terminal.selection}}", { "terminal.selection": "" }, connections)({ type: "ssh", connectionId: "c1", connectionName: "a" }))
      .toEqual({ unknown: ["terminal.selection"] });
  });

  it.each([
    "/tmp/$(id)", "/tmp/`id`", "/tmp/a;id", "/tmp/a&id", "/tmp/a|id", "/tmp/a\nid", "/tmp/a\rid", "/tmp/a\u001b[201~id",
    "/tmp/a'b", '/tmp/a"b', "/tmp/a>b", "/tmp/%PATH%", "/tmp/a\u0085id",
  ])("does not put a reported directory with shell syntax into a command: %j", (cwd) => {
    useTerminalCwdStore.getState().setCwd("s3", cwd);
    const textFor = snippetTextFor("cd {{terminal.cwd}}", {}, connections);
    expect(textFor({ id: "s3", type: "ssh", connectionId: "c1", connectionName: "a" })).toEqual({ unknown: ["terminal.cwd"] });
  });

  it.each(["/srv/my app", "C:/Users/me/src", "/home/é/日本", "/opt/a-b_c.d+e@f:g,h=i~"])("keeps an ordinary directory: %s", (cwd) => {
    useTerminalCwdStore.getState().setCwd("s4", cwd);
    expect(targetContext({ id: "s4", type: "local", connectionId: "", connectionName: "" }, []).terminalCwd).toBe(cwd);
  });

  it("takes one uuid and time for the whole run", () => {
    const r = resolveSnippetPayload(script("{{uuid}} {{time}}"), { connectionHost: "", connectionUsername: "", connectionName: "" });
    expect(r.initialValues.uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.initialValues.time).toMatch(/^\d\d:\d\d:\d\d$/);
  });

  it("reads the selection from the origin terminal and the clipboard only when used", async () => {
    expect(await sharedInputsFor("{{terminal.selection}}", "s1")).toEqual({ selection: "sel-s1" });
    expect(await sharedInputsFor("{{clipboard}}", "s1")).toEqual({ clipboard: "clip" });
    expect(await sharedInputsFor("ls", "s1")).toEqual({});
  });
});
