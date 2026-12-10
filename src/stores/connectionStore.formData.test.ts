// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Connection } from "@/types";
import { connectionFromForm, connectionToFormData } from "./connectionStore";

describe("connectionToFormData", () => {
  it("carries the port-knock settings", () => {
    const port_knock = { enabled: true, window_secs: 60 };
    expect(connectionToFormData({ id: "c", name: "n", port_knock } as Connection).port_knock).toEqual(port_knock);
  });
});

describe("connectionFromForm on a host saved by a newer version", () => {
  it("keeps its type and the fields this version does not know", () => {
    const prev = {
      ...connectionFromForm({ host: "h", port: 3389, username: "u", tags: [] }, { id: "c1", now: "t0" }),
      connection_type: "rdp",
      rdp: { domain: "CORP" },
    } as unknown as Connection;

    const next = connectionFromForm({ ...connectionToFormData(prev), name: "renamed" }, { id: "c1", now: "t1", prev });

    expect(next.name).toBe("renamed");
    expect(next.connection_type).toBe("rdp");
    expect((next as unknown as { rdp: unknown }).rdp).toEqual({ domain: "CORP" });
  });

  it("never carries a known field over from the previous version of the host", () => {
    const prev = connectionFromForm({ host: "h", port: 22, username: "u", tags: [], notes: "old" }, { id: "c1", now: "t0" });
    const next = connectionFromForm({ host: "h", port: 22, username: "u", tags: [], notes: undefined }, { id: "c1", now: "t1", prev });
    expect(next.notes).toBeUndefined();
  });
});
