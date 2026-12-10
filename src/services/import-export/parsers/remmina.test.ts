// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/invoke";
import { detectFormat } from "../formats";
import { bundleFromRemmina, extractRemminaBundle } from "./remmina";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));

const profile = (fields: Record<string, string>) =>
  ["[remmina]", ...Object.entries(fields).map(([k, v]) => `${k}=${v}`), ""].join("\n");

const rdp = profile({ name: "Domain controller", group: "Work/Windows", protocol: "RDP", server: "dc.corp.example:3390", username: "admin", domain: "CORP", password: "." });
const vnc = profile({ name: "Pi", group: "Lab", protocol: "VNC", server: "10.0.0.9:1", username: "" });
const ssh = profile({ name: "", group: "", protocol: "SSH", server: "[2001:db8::1]:2222", username: "deploy", ssh_auth: "3" });
const spice = profile({ name: "Spice", protocol: "SPICE", server: "vm.example.com" });

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

describe("Remmina import", () => {
  it("detects a profile", () => {
    expect(detectFormat(rdp)).toBe("remmina");
  });

  it("maps RDP, VNC and SSH profiles into folders and skips other protocols", () => {
    expect(bundleFromRemmina([{ text: rdp }, { text: vnc }, { text: ssh }, { text: spice }])).toMatchObject({
      folders: [
        { _eid: "rf0", name: "Work", object_type: "connection" },
        { _eid: "rf1", name: "Windows", object_type: "connection", parent_folder_eid: "rf0" },
        { _eid: "rf2", name: "Lab", object_type: "connection" },
      ],
      connections: [
        { name: "Domain controller", host: "dc.corp.example", port: 3390, username: "admin", tags: [], connection_type: "rdp", rdp: { domain: "CORP" }, _folder_eid: "rf1" },
        { name: "Pi", host: "10.0.0.9", port: 5901, username: "", tags: [], connection_type: "vnc", _folder_eid: "rf2" },
        { name: "2001:db8::1", host: "2001:db8::1", port: 2222, username: "deploy", auth_type: "key", tags: [], connection_type: "ssh", _folder_eid: undefined },
      ],
    });
  });

  it("uses the desktop default ports and never imports the encrypted value as a password", () => {
    const bundle = bundleFromRemmina([{ text: profile({ protocol: "RDP", server: "win.example.com", password: "c2VjcmV0" }) }]);
    expect(bundle.connections).toEqual([
      { name: "win.example.com", host: "win.example.com", port: 3389, username: "", tags: [], connection_type: "rdp", _folder_eid: undefined },
    ]);
  });

  it("attaches the passwords the desktop app decrypted", async () => {
    vi.mocked(invoke).mockResolvedValue([{ text: rdp, password: "Hunter2" }, { text: vnc, password: null }]);
    const bundle = await extractRemminaBundle("/home/alex/remmina");
    expect(invoke).toHaveBeenCalledWith("remmina_read_profiles", { dir: "/home/alex/remmina" });
    expect(bundle.connections.map((c) => c.password)).toEqual(["Hunter2", undefined]);
  });
});
