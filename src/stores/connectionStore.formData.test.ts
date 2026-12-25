// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Connection } from "@/types";
import { connectionFromForm, connectionToFormData } from "./connectionStore";

describe("connectionToFormData", () => {
  it("carries the port-knock settings", () => {
    const port_knock = { enabled: true, window_secs: 60 };
    expect(connectionToFormData({ id: "c", name: "n", port_knock } as Connection).port_knock).toEqual(port_knock);
  });

  it("carries the remote desktop settings", () => {
    const rdp = { domain: "CORP", view_only: true };
    const vnc = { view_only: true };
    expect(connectionToFormData({ id: "c", name: "n", connection_type: "rdp", rdp } as Connection).rdp).toEqual(rdp);
    expect(connectionToFormData({ id: "c", name: "n", connection_type: "vnc", vnc } as Connection).vnc).toEqual(vnc);
  });

  it("carries the local terminal settings", () => {
    const local = { shell: "/bin/zsh", cwd: "~/work", startup_command: "tmux attach -t first" };
    expect(connectionToFormData({ id: "c", name: "n", connection_type: "local", local } as Connection).local).toEqual(local);
  });
});

describe("connectionFromForm on a host saved by a newer version", () => {
  it("keeps its type and the fields this version does not know", () => {
    const prev = {
      ...connectionFromForm({ host: "h", port: 5930, username: "u", tags: [] }, { id: "c1", now: "t0" }),
      connection_type: "spice",
      spice: { ticket: "x" },
    } as unknown as Connection;

    const next = connectionFromForm({ ...connectionToFormData(prev), name: "renamed" }, { id: "c1", now: "t1", prev });

    expect(next.name).toBe("renamed");
    expect(next.connection_type).toBe("spice");
    expect((next as unknown as { spice: unknown }).spice).toEqual({ ticket: "x" });
  });

  it("never carries a known field over from the previous version of the host", () => {
    const prev = connectionFromForm({ host: "h", port: 22, username: "u", tags: [], notes: "old" }, { id: "c1", now: "t0" });
    const next = connectionFromForm({ host: "h", port: 22, username: "u", tags: [], notes: undefined }, { id: "c1", now: "t1", prev });
    expect(next.notes).toBeUndefined();
  });

  it("treats the remote desktop settings as known fields", () => {
    const prev = connectionFromForm({ host: "h", port: 3389, username: "u", tags: [], connection_type: "rdp", rdp: { domain: "CORP" }, vnc: { view_only: true } }, { id: "c1", now: "t0" });
    const next = connectionFromForm({ host: "h", port: 3389, username: "u", tags: [], connection_type: "rdp" }, { id: "c1", now: "t1", prev });
    expect(next.rdp).toBeUndefined();
    expect(next.vnc).toBeUndefined();
  });
});
