// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { detectFormat } from "../formats";
import { parseImport } from "../importers";
import { bundleFromRdpFile } from "./rdpfile";

const rdp = (...lines: string[]) => ["screen mode id:i:2", "use multimon:i:0", ...lines, "password 51:b:01000000D08C9DDF"].join("\r\n");

describe(".rdp file import", () => {
  it("is detected from its full address line", () => {
    expect(detectFormat(rdp("full address:s:win.example.com"))).toBe("rdpfile");
    expect(detectFormat(rdp("Full Address:s:win.example.com"))).toBe("rdpfile");
  });

  it("names the host after the file and splits a DOMAIN\\user name", () => {
    const bundle = bundleFromRdpFile(rdp("full address:s:win.example.com:3390", "username:s:CORP\\alex"), "Build server.rdp");
    expect(bundle.connections).toEqual([
      { name: "Build server", host: "win.example.com", port: 3390, username: "alex", tags: [], connection_type: "rdp", rdp: { domain: "CORP" } },
    ]);
    expect(bundle.notices).toEqual([]);
  });

  it("falls back to the host name, server port and the domain setting", () => {
    const bundle = bundleFromRdpFile(rdp("full address:s:[2001:db8::1]", "server port:i:3391", "username:s:alex@corp.example", "domain:s:LAB"));
    expect(bundle.connections).toEqual([
      { name: "2001:db8::1", host: "2001:db8::1", port: 3391, username: "alex@corp.example", tags: [], connection_type: "rdp", rdp: { domain: "LAB" } },
    ]);
  });

  it("uses the default port and imports without a username", () => {
    expect(bundleFromRdpFile(rdp("full address:s:10.0.0.5")).connections).toEqual([
      { name: "10.0.0.5", host: "10.0.0.5", port: 3389, username: "", tags: [], connection_type: "rdp" },
    ]);
  });

  it("imports the host and reports an RD Gateway it cannot use", () => {
    const bundle = bundleFromRdpFile(rdp("full address:s:win.example.com", "gatewayhostname:s:gw.example.com", "gatewayusagemethod:i:1"));
    expect(bundle.connections).toHaveLength(1);
    expect(bundle.notices).toEqual([{ kind: "gateway", text: "gw.example.com" }]);
    const unused = bundleFromRdpFile(rdp("full address:s:win.example.com", "gatewayhostname:s:gw.example.com", "gatewayusagemethod:i:0"));
    expect(unused.notices ?? []).toEqual([]);
  });

  it("routes pasted text with the file name to the RDP importer", async () => {
    const outcome = await parseImport(rdp("full address:s:win.example.com"), "office.rdp");
    expect("connections" in outcome && outcome.connections[0].name).toBe("office");
  });
});
