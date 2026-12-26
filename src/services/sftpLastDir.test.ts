// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";

const sftp = vi.hoisted(() => ({
  sftpCanonicalize: vi.fn(async () => "/home/u"),
  sftpIsDir: vi.fn(async (_id: string, _path: string) => true),
  fsIsDir: vi.fn(async (_path: string) => true),
  fsHomeDir: vi.fn(async () => "C:\\Users\\u"),
  wslHomeDir: vi.fn(async (distro: string) => `\\\\wsl$\\${distro}\\home\\u`),
}));
vi.mock("@/services/sftp", () => sftp);

import { isDirOn, openingLocalDir, openingSftpDir, rememberSftpDir } from "./sftpLastDir";

afterEach(() => {
  localStorage.clear();
  sftp.sftpIsDir.mockReset().mockResolvedValue(true);
  sftp.fsIsDir.mockReset().mockResolvedValue(true);
});

test("a host never browsed opens at home without a stat", async () => {
  expect(await openingSftpDir("s1", "c1")).toEqual({ home: "/home/u", cwd: "/home/u" });
  expect(sftp.sftpIsDir).not.toHaveBeenCalled();
});

test("reopens the folder last listed on the same host only", async () => {
  rememberSftpDir("c1", "/var/log");
  expect(await openingSftpDir("s1", "c1")).toEqual({ home: "/home/u", cwd: "/var/log" });
  expect(sftp.sftpIsDir).toHaveBeenCalledWith("s1", "/var/log");
  expect((await openingSftpDir("s2", "c2")).cwd).toBe("/home/u");
});

test("falls back to home when the remembered folder is gone or the stat fails", async () => {
  rememberSftpDir("c1", "/gone");
  sftp.sftpIsDir.mockResolvedValueOnce(false);
  expect((await openingSftpDir("s1", "c1")).cwd).toBe("/home/u");
  sftp.sftpIsDir.mockRejectedValueOnce(new Error("permission denied"));
  expect((await openingSftpDir("s1", "c1")).cwd).toBe("/home/u");
});

test("corrupt storage reads as nothing remembered", async () => {
  localStorage.setItem("voltius.sftp.last_dir", "{not json");
  expect((await openingSftpDir("s1", "c1")).cwd).toBe("/home/u");
  rememberSftpDir("c1", "/srv");
  expect((await openingSftpDir("s1", "c1")).cwd).toBe("/srv");
});

test("a wanted folder comes before the one last listed, which comes before home", async () => {
  rememberSftpDir("c1", "/var/log");
  expect((await openingSftpDir("s1", "c1", "/srv/app")).cwd).toBe("/srv/app");

  sftp.sftpIsDir.mockImplementation(async (_id, path) => path !== "/srv/app");
  expect(await openingSftpDir("s1", "c1", "/srv/app")).toEqual({ home: "/home/u", cwd: "/var/log" });

  sftp.sftpIsDir.mockResolvedValue(false);
  expect((await openingSftpDir("s1", "c1", "/srv/app")).cwd).toBe("/home/u");
});

test("this machine opens at a wanted folder that exists here, else at home", async () => {
  expect(await openingLocalDir(undefined, "D:\\work")).toEqual({ home: "C:\\Users\\u", cwd: "D:\\work" });
  expect(sftp.fsIsDir).toHaveBeenCalledWith("D:\\work");

  sftp.fsIsDir.mockResolvedValue(false);
  expect((await openingLocalDir(undefined, "/home/other/work")).cwd).toBe("C:\\Users\\u");
  expect(await openingLocalDir()).toEqual({ home: "C:\\Users\\u", cwd: "C:\\Users\\u" });
});

test("a WSL distro opens at its own home", async () => {
  expect((await openingLocalDir("Ubuntu")).cwd).toBe("\\\\wsl$\\Ubuntu\\home\\u");
});

test("a folder is looked up on the session's host, or on this machine without a session", async () => {
  expect(await isDirOn("s1", "/srv")).toBe(true);
  expect(sftp.sftpIsDir).toHaveBeenLastCalledWith("s1", "/srv");
  expect(await isDirOn(null, "/srv")).toBe(true);
  expect(sftp.fsIsDir).toHaveBeenLastCalledWith("/srv");

  sftp.fsIsDir.mockRejectedValueOnce(new Error("bad path"));
  expect(await isDirOn(null, "C:\\gone")).toBe(false);
});
