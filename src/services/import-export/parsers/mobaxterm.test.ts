// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { connectionsFromMobaXterm } from "./mobaxterm";

describe("connectionsFromMobaXterm", () => {
  const ini = [
    "[Bookmarks_1]",
    "SubRep=Prod",
    "web=#109#0%web.example.com%2222%deploy%0",
    "no-user=#109#0%db.example.com%22%%3",
    "no-host=#109#0%%22%deploy%0",
    "rdp-icon=#91#0%win.example.com%3389%admin",
  ].join("\n");

  it("keeps sessions without a saved username, which MobaXterm asks at login", () => {
    expect(connectionsFromMobaXterm(ini)).toEqual([
      { name: "web", host: "web.example.com", port: 2222, username: "deploy", auth_type: "password", tags: ["Prod"] },
      { name: "no-user", host: "db.example.com", port: 22, username: "", auth_type: "key", tags: ["Prod"] },
      { name: "rdp-icon", host: "win.example.com", port: 3389, username: "admin", auth_type: "password", tags: ["Prod"] },
    ]);
  });

  it("reads the session type from the first field, not the icon", () => {
    expect(connectionsFromMobaXterm("custom=#130#0%box.example.com%22%root%0")).toEqual([
      { name: "custom", host: "box.example.com", port: 22, username: "root", auth_type: "password", tags: [] },
    ]);
  });

  it("imports RDP sessions and splits a DOMAIN\\user name", () => {
    const text = [
      "[Bookmarks]",
      "SubRep=Windows",
      "dc=#91#4%dc.corp.example%3390%CORP\\admin%%-1%-1%%%%%0%0%%%%-1%0",
      "plain=#91#4%win.example.com%%alice",
    ].join("\n");
    expect(connectionsFromMobaXterm(text)).toEqual([
      { name: "dc", host: "dc.corp.example", port: 3390, username: "admin", tags: ["Windows"], connection_type: "rdp", rdp: { domain: "CORP" } },
      { name: "plain", host: "win.example.com", port: 3389, username: "alice", tags: ["Windows"], connection_type: "rdp" },
    ]);
  });

  it("imports VNC sessions without a username", () => {
    expect(connectionsFromMobaXterm("vnc=#128#5%10.0.0.9%%%-1")).toEqual([
      { name: "vnc", host: "10.0.0.9", port: 5900, username: "", tags: [], connection_type: "vnc" },
    ]);
  });

  it("skips session types it does not import", () => {
    const text = ["sftp=#140#7%files.example.com%22%deploy", "browser=#151#11%https://example.com", "none=#109#%x%22"].join("\n");
    expect(connectionsFromMobaXterm(text)).toEqual([]);
  });
});
