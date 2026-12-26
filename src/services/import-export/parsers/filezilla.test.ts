// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@/lib/invoke";
import { detectFormat } from "../formats";
import { bundleFromFileZilla, extractFileZillaBundle } from "./filezilla";

vi.mock("@/lib/invoke", () => ({ invoke: vi.fn() }));

const KEY_PATH = "C:\\Users\\Artem\\.ssh\\local-server";
const PRIVATE_KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n";

const xml = (servers: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<FileZilla3 version="3.72.1" platform="windows">\n<Servers>${servers}</Servers>\n</FileZilla3>`;

const server = (fields: Record<string, string>, extra = "") =>
  `<Server>${Object.entries(fields).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}${extra}</Server>`;

const withKey = server({ Host: "192.168.1.45", Port: "22", Protocol: "1", User: "root", Keyfile: KEY_PATH, Logontype: "5", Name: "LOCAL" });
const ftp = (protocol: string, extra = "") => server({ Host: "ftp.example.com", Port: "2121", Protocol: protocol, User: "web", Logontype: "1", Name: "Site" }, extra);

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

describe("FileZilla import", () => {
  it("detects an export", () => {
    expect(detectFormat(xml(withKey))).toBe("filezilla");
  });

  it("imports an SFTP site and names the key file it needs", () => {
    const bundle = bundleFromFileZilla(xml(withKey));
    expect(bundle.connections).toEqual([
      { name: "LOCAL", host: "192.168.1.45", port: 22, username: "root", auth_type: "key", tags: [], connection_type: "ssh", _folder_eid: undefined, _key_eid: "k0" },
    ]);
    expect(bundle.keys).toEqual([]);
    expect(bundle.keyRefs).toEqual([{ _eid: "k0", name: "local-server", public_key: "" }]);
  });

  it("keeps nested folders", () => {
    const bundle = bundleFromFileZilla(xml(`<Folder expanded="1">Work&#xA;<Folder expanded="0">Web${ftp("4")}</Folder>${withKey}</Folder>`));
    expect(bundle.folders).toEqual([
      { _eid: "ff0", name: "Work", object_type: "connection" },
      { _eid: "ff1", name: "Web", object_type: "connection", parent_folder_eid: "ff0" },
    ]);
    expect(bundle.connections.map((c) => [c.name, c._folder_eid])).toEqual([["Site", "ff1"], ["LOCAL", "ff0"]]);
  });

  it("turns TLS on for FTP sites unless they ask for plain FTP, and skips other protocols", () => {
    const bundle = bundleFromFileZilla(xml(["0", "4", "6", "3", "7"].map((p) => ftp(p)).join("")));
    expect(bundle.connections.map((c) => [c.connection_type, c.ftp_secure, c.port])).toEqual([["ftp", true, 2121], ["ftp", true, 2121], ["ftp", false, 2121]]);
  });

  it("reads saved passwords but not those behind a master password", () => {
    const passwords = ['<Pass encoding="base64">SHVudGVyMi3DqQ==</Pass>', "<Pass>old</Pass>", '<Pass encoding="crypt" pubkey="x">AAAA</Pass>'];
    expect(bundleFromFileZilla(xml(passwords.map((p) => ftp("0", p)).join(""))).connections.map((c) => c.password)).toEqual(["Hunter2-é", "old", undefined]);
  });

  it("fills in what a site leaves out", () => {
    const bundle = bundleFromFileZilla(xml(`${server({ Host: "ftp.example.com", Protocol: "0", Logontype: "0" })}${server({ Host: "sftp.example.com", Protocol: "1", Comments: "ask Sam" }, "Old name")}`));
    expect(bundle.connections).toMatchObject([
      { name: "ftp.example.com", port: 21, username: "anonymous" },
      { name: "Old name", port: 22, username: "", notes: "ask Sam" },
    ]);
  });

  it("copies the key files when it reads FileZilla on this computer", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) =>
      cmd === "filezilla_sites" ? xml(withKey) : { config: null, configError: null, includes: {}, keys: { [KEY_PATH]: { privateKey: PRIVATE_KEY, publicKey: null, privateReadable: true } } });
    const bundle = await extractFileZillaBundle();
    expect(invoke).toHaveBeenCalledWith("openssh_config_read", { keyPaths: [KEY_PATH], privateKeys: "read" });
    expect(bundle.keys).toEqual([{ _eid: "k0", name: "local-server", tags: [], private_key: PRIVATE_KEY }]);
    expect(bundle.connections[0]._key_eid).toBe("k0");
  });

  it("rejects a file that is not a FileZilla export", () => {
    expect(() => bundleFromFileZilla("<other/>")).toThrow();
  });
});
