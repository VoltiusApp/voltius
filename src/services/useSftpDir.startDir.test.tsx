import { test, expect, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { Connection } from "@/types";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/services/sftpTarget", () => ({ connectFileBackend: vi.fn(async () => "sftp-1") }));
vi.mock("@/services/sftp", () => ({
  sftpClose: vi.fn(async () => {}),
  sftpCanonicalize: vi.fn(async () => "/home/u"),
  sftpIsDir: vi.fn(async () => true),
  sftpListDir: vi.fn(async () => []),
  sftpMkdir: vi.fn(), sftpRename: vi.fn(), sftpDelete: vi.fn(), sftpTouch: vi.fn(),
}));

import { useSftpDir } from "./useSftpDir";

const conn = (id: string) => ({ id, host: "box", port: 22, username: "u" }) as Connection;

test("a fresh connection opens in the folder a saved pair asks for", async () => {
  const { result } = renderHook(() => useSftpDir(conn("c-start"), { key: "c-start", path: "/srv/app" }));
  await waitFor(() => expect(result.current.phase.tag).toBe("connected"));
  expect(result.current.cwd).toBe("/srv/app");
});

test("a folder meant for another host is not used", async () => {
  const { result } = renderHook(() => useSftpDir(conn("c-other"), { key: "c-start", path: "/srv/app" }));
  await waitFor(() => expect(result.current.phase.tag).toBe("connected"));
  expect(result.current.cwd).toBe("/home/u");
});
