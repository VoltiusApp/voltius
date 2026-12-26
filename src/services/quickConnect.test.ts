import { describe, expect, it } from "vitest";
import { buildAddressQuickConnectConnection, parseQuickConnect } from "./quickConnect";

describe("parseQuickConnect: web", () => {
  it("reads 'https host:port'", () => {
    expect(parseQuickConnect("https 1.1.1.1:8001")).toEqual({ kind: "web", host: "1.1.1.1", port: 8001, secure: true });
  });

  it("reads a URL and drops its path", () => {
    expect(parseQuickConnect("https://192.168.1.3:8006/#v1:0")).toEqual({ kind: "web", host: "192.168.1.3", port: 8006, secure: true });
  });

  it("defaults the port to the scheme's", () => {
    expect(parseQuickConnect("https example.com")).toMatchObject({ port: 443, secure: true });
    expect(parseQuickConnect("http example.com")).toMatchObject({ port: 80, secure: false });
    expect(parseQuickConnect("HTTP://nas.local:5000")).toEqual({ kind: "web", host: "nas.local", port: 5000, secure: false });
  });

  it("reads a bracketed IPv6 host", () => {
    expect(parseQuickConnect("https [::1]:8443")).toEqual({ kind: "web", host: "::1", port: 8443, secure: true });
    expect(parseQuickConnect("https fe80::1")).toEqual({ kind: "web", host: "fe80::1", port: 443, secure: true });
  });

  it("is not read as ssh, and ssh is unaffected", () => {
    expect(parseQuickConnect("https 1.1.1.1:8001")?.kind).toBe("web");
    expect(parseQuickConnect("ssh carl@1.1.1.1:2222")).toEqual({ kind: "ssh", user: "carl", host: "1.1.1.1", port: 2222 });
    expect(parseQuickConnect("1.1.1.1:2222")?.kind).toBe("ssh");
  });

  it("ignores an incomplete or invalid address", () => {
    expect(parseQuickConnect("https")).toBeNull();
    expect(parseQuickConnect("https ")).toBeNull();
    expect(parseQuickConnect("https host:99999")).toEqual({ kind: "invalid-port", port: "99999" });
    expect(parseQuickConnect("https [::1")?.kind).not.toBe("web");
  });

  it("builds an unsaved web connection", () => {
    const c = buildAddressQuickConnectConnection({ kind: "web", host: "1.1.1.1", port: 8001, secure: true });
    expect(c).toMatchObject({ connection_type: "web", web_secure: true, host: "1.1.1.1", port: 8001, name: "1.1.1.1:8001" });
    expect(buildAddressQuickConnectConnection({ kind: "web", host: "h", port: 443, secure: true }).name).toBe("h");
  });
});

describe("parseQuickConnect: vnc", () => {
  it("reads 'vnc host', a vnc:// URL and a bracketed IPv6 host", () => {
    expect(parseQuickConnect("vnc 10.0.0.9")).toEqual({ kind: "desktop", protocol: "vnc", host: "10.0.0.9", port: 5900 });
    expect(parseQuickConnect("vnc://lab.local:5901")).toEqual({ kind: "desktop", protocol: "vnc", host: "lab.local", port: 5901 });
    expect(parseQuickConnect("VNC [fd00::9]:5902")).toEqual({ kind: "desktop", protocol: "vnc", host: "fd00::9", port: 5902 });
  });

  it("rejects an invalid port", () => {
    expect(parseQuickConnect("vnc host:0")).toEqual({ kind: "invalid-port", port: "0" });
  });

  it("builds an unsaved VNC connection named after its address", () => {
    const c = buildAddressQuickConnectConnection({ kind: "desktop", protocol: "vnc", host: "10.0.0.9", port: 5901 });
    expect(c).toMatchObject({ connection_type: "vnc", host: "10.0.0.9", port: 5901, username: "", name: "10.0.0.9:5901" });
    expect(c.web_secure).toBeUndefined();
    expect(buildAddressQuickConnectConnection({ kind: "desktop", protocol: "vnc", host: "h", port: 5900 }).name).toBe("h");
  });
});

describe("parseQuickConnect: telnet", () => {
  it("reads 'telnet host', a telnet:// URL and a bracketed IPv6 host, on port 23 by default", () => {
    expect(parseQuickConnect("telnet olt.lab")).toEqual({ kind: "telnet", host: "olt.lab", port: 23 });
    expect(parseQuickConnect("telnet://10.0.0.5:2323")).toEqual({ kind: "telnet", host: "10.0.0.5", port: 2323 });
    expect(parseQuickConnect("TELNET [fd00::5]")).toEqual({ kind: "telnet", host: "fd00::5", port: 23 });
  });

  it("reads the telnet command's own 'host port' form and a user for the login prompt", () => {
    expect(parseQuickConnect("telnet 10.0.0.5 2323")).toEqual({ kind: "telnet", host: "10.0.0.5", port: 2323 });
    expect(parseQuickConnect("telnet admin@olt.lab")).toEqual({ kind: "telnet", host: "olt.lab", port: 23, user: "admin" });
    expect(parseQuickConnect("telnet://admin@olt.lab:2323/")).toEqual({ kind: "telnet", host: "olt.lab", port: 2323, user: "admin" });
  });

  it("rejects an invalid port", () => {
    expect(parseQuickConnect("telnet olt.lab:0")).toEqual({ kind: "invalid-port", port: "0" });
    expect(parseQuickConnect("telnet olt.lab port")).toEqual({ kind: "invalid-port", port: "port" });
  });

  it("builds an unsaved telnet connection named after its address", () => {
    const c = buildAddressQuickConnectConnection({ kind: "telnet", host: "olt.lab", port: 2323 });
    expect(c).toMatchObject({ connection_type: "telnet", host: "olt.lab", port: 2323, username: "", name: "olt.lab:2323" });
    expect(buildAddressQuickConnectConnection({ kind: "telnet", host: "olt.lab", port: 23 }).name).toBe("olt.lab");
    expect(buildAddressQuickConnectConnection({ kind: "telnet", host: "fd00::5", port: 2323 }).name).toBe("[fd00::5]:2323");
    expect(buildAddressQuickConnectConnection({ kind: "telnet", host: "olt.lab", port: 23, user: "admin" }).username).toBe("admin");
  });
});

describe("parseQuickConnect: rdp", () => {
  it("reads 'rdp host', an rdp:// URL and a bracketed IPv6 host, on port 3389 by default", () => {
    expect(parseQuickConnect("rdp win.corp")).toEqual({ kind: "desktop", protocol: "rdp", host: "win.corp", port: 3389 });
    expect(parseQuickConnect("rdp://win.corp:3390")).toEqual({ kind: "desktop", protocol: "rdp", host: "win.corp", port: 3390 });
    expect(parseQuickConnect("RDP://[fd00::9]")).toEqual({ kind: "desktop", protocol: "rdp", host: "fd00::9", port: 3389 });
  });

  it("rejects an invalid port", () => {
    expect(parseQuickConnect("rdp://host:70000")).toEqual({ kind: "invalid-port", port: "70000" });
  });

  it("builds an unsaved RDP connection named after its address", () => {
    const c = buildAddressQuickConnectConnection({ kind: "desktop", protocol: "rdp", host: "win.corp", port: 3390 });
    expect(c).toMatchObject({ connection_type: "rdp", host: "win.corp", port: 3390, username: "", name: "win.corp:3390" });
    expect(buildAddressQuickConnectConnection({ kind: "desktop", protocol: "rdp", host: "win.corp", port: 3389 }).name).toBe("win.corp");
  });
});
