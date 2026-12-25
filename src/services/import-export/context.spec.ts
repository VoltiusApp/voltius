// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Connection } from "@/types";
import { findDupes } from "./context";

describe("findDupes", () => {
  it("tells serial connections apart by port", () => {
    const existing = { id: "com3", connection_type: "serial", serial_port: "COM3", tags: [] } as unknown as Connection;
    const dupes = findDupes(
      { existingConnections: [existing], existingKeys: [], existingIdentities: [], existingSnippets: [], existingPfRules: [] },
      "personal",
    );
    expect(dupes.connection({ connection_type: "serial", serial_port: "COM3", tags: [] })).toBe("com3");
    expect(dupes.connection({ connection_type: "serial", serial_port: "COM4", tags: [] })).toBeUndefined();
  });

  it("tells local terminals apart by name and startup command", () => {
    const existing = {
      id: "l1", name: "tmux first", connection_type: "local", host: "", port: 0, username: "", tags: [],
      local: { shell: "/bin/zsh", cwd: "~/work", startup_command: "tmux attach -t first" },
    } as unknown as Connection;
    const dupes = findDupes(
      { existingConnections: [existing], existingKeys: [], existingIdentities: [], existingSnippets: [], existingPfRules: [] },
      "personal",
    );
    expect(dupes.connection({ ...existing, tags: [] } as never)).toBe("l1");
    expect(dupes.connection({ ...existing, name: "tmux second", tags: [] } as never)).toBeUndefined();
    expect(dupes.connection({ ...existing, local: { shell: "/bin/zsh", startup_command: "tmux attach -t first" }, tags: [] } as never)).toBeUndefined();
  });
});
