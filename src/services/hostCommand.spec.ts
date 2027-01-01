import { describe, it, expect } from "vitest";
import { resolveHostCommand, inlineCommandForBackend } from "./hostCommand";
import type { Connection } from "@/types";

function mkConn(over: Partial<Connection>): Connection {
  return {
    id: "c", host: "h", port: 22, username: "u", auth_type: "password",
    tags: [], created_at: "", last_used_at: null, vault_id: "personal", clocks: {},
    updated_at: "", ...over,
  } as Connection;
}

describe("resolveHostCommand", () => {
  it("returns null when neither field is set", () => {
    expect(resolveHostCommand(mkConn({}), "pre")).toBeNull();
    expect(resolveHostCommand(mkConn({}), "post")).toBeNull();
  });

  it("returns inline for a plain string", () => {
    expect(resolveHostCommand(mkConn({ pre_command: "uptime" }), "pre"))
      .toEqual({ kind: "inline", text: "uptime" });
  });

  it("treats a blank or whitespace-only string as unset", () => {
    expect(resolveHostCommand(mkConn({ pre_command: "   " }), "pre")).toBeNull();
  });

  it("returns snippet when a snippet id is set", () => {
    expect(resolveHostCommand(mkConn({ pre_snippet_id: "s1" }), "pre"))
      .toEqual({ kind: "snippet", id: "s1" });
  });

  it("prefers the snippet id when both are set", () => {
    expect(resolveHostCommand(mkConn({ pre_command: "uptime", pre_snippet_id: "s1" }), "pre"))
      .toEqual({ kind: "snippet", id: "s1" });
  });

  it("reads the post slot independently of the pre slot", () => {
    const conn = mkConn({ pre_snippet_id: "s1", post_command: "sync" });
    expect(resolveHostCommand(conn, "post")).toEqual({ kind: "inline", text: "sync" });
  });
});

describe("inlineCommandForBackend", () => {
  it("passes an inline command through", () => {
    expect(inlineCommandForBackend(mkConn({ pre_command: "uptime" }), "pre")).toBe("uptime");
    expect(inlineCommandForBackend(mkConn({ post_command: "sync" }), "post")).toBe("sync");
  });

  it("withholds it in snippet mode so nothing races the frontend run", () => {
    expect(inlineCommandForBackend(mkConn({ pre_snippet_id: "s1" }), "pre")).toBeUndefined();
  });

  it("withholds it when a stale inline string sits behind a snippet id", () => {
    expect(inlineCommandForBackend(mkConn({ pre_command: "uptime", pre_snippet_id: "s1" }), "pre"))
      .toBeUndefined();
  });

  it("is undefined when nothing is configured", () => {
    expect(inlineCommandForBackend(mkConn({}), "pre")).toBeUndefined();
    expect(inlineCommandForBackend(mkConn({}), "post")).toBeUndefined();
  });
});

describe("the global session pre-command", () => {
  it("runs on a host that follows it", () => {
    expect(resolveHostCommand(mkConn({}), "pre", "cd /apps")).toEqual({ kind: "inline", text: "cd /apps" });
    expect(inlineCommandForBackend(mkConn({}), "pre", "cd /apps")).toBe("cd /apps");
  });

  it("gives way to a host saved with its own command", () => {
    expect(resolveHostCommand(mkConn({ pre_command: "uptime" }), "pre", "cd /apps"))
      .toEqual({ kind: "inline", text: "uptime" });
    expect(resolveHostCommand(mkConn({ pre_snippet_id: "s1" }), "pre", "cd /apps"))
      .toEqual({ kind: "snippet", id: "s1" });
  });

  it("follows the global one on a host set to inherit, even with stale fields saved", () => {
    expect(resolveHostCommand(mkConn({ pre_command: "old", pre_command_mode: "inherit" }), "pre", "cd /apps"))
      .toEqual({ kind: "inline", text: "cd /apps" });
  });

  it("lets a host set to custom stay empty instead of inheriting", () => {
    expect(resolveHostCommand(mkConn({ pre_command_mode: "custom" }), "pre", "cd /apps")).toBeNull();
  });

  it("never reaches the post slot", () => {
    expect(resolveHostCommand(mkConn({ post_command: "sync" }), "post", "cd /apps"))
      .toEqual({ kind: "inline", text: "sync" });
    expect(resolveHostCommand(mkConn({}), "post", "cd /apps")).toBeNull();
  });

  it("is opt-in on a serial host, where a shell command does no good", () => {
    const serial = mkConn({ connection_type: "serial" });
    expect(resolveHostCommand(serial, "pre", "cd /apps")).toBeNull();
    expect(resolveHostCommand({ ...serial, pre_command_mode: "inherit" }, "pre", "cd /apps"))
      .toEqual({ kind: "inline", text: "cd /apps" });
  });

  it("trims it, and treats a blank one as unset", () => {
    expect(resolveHostCommand(mkConn({}), "pre", "  cd /apps  ")).toEqual({ kind: "inline", text: "cd /apps" });
    expect(resolveHostCommand(mkConn({}), "pre", "   ")).toBeNull();
  });
});
